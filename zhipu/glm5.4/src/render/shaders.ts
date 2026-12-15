// GLSL ES 3.00 着色器源码。恒星外观公式与 src/render/star-appearance.ts 一致，
// 视位置公式与 src/astro/stars.ts 的 starApparentApprox 一致（JS 镜像与精度测试见 star-frame.ts）。

const HEADER = `#version 300 es
precision highp float;
precision highp int;
`;

/** 星表记录的属性声明（28 字节记录直接作为顶点属性，见 src/data/star-format.ts）。 */
const RECORD_ATTRIBUTES = `layout(location = 0) in uint aRaQ;    // 赤经 × 2^32/360
layout(location = 1) in int aDecQ;   // 赤纬 × 2^31/90
layout(location = 2) in ivec2 aPm;   // μα*、μδ（mas/年）
layout(location = 3) in int aPlx;    // 视差 × 10（mas）
layout(location = 4) in uint aMag;   // (V + 4) × 100（无符号类型必须对应 uint，否则 WebGL2 拒绝绘制）
layout(location = 5) in int aBv;     // (B−V) × 100
layout(location = 6) in uint aFlags; // 位 0：历元 J1991.25
`;

/** 每帧共享的 uniform：视位置参数、相机、外观。 */
const FRAME_UNIFORMS = `uniform mat3 uToHorizon;    // GCRS → 地平系 (N, Up, E)
uniform vec3 uBeta;         // 观测者质心速度 / c
uniform vec3 uObsPos;       // 观测者质心位置（AU）
uniform vec3 uSunDir;       // 自观测者指向太阳
uniform float uDeflectK;    // 太阳引力偏转常数 / 日地距离
uniform float uDt2000;      // 自 J2000.0 的年数
uniform float uDt1991;      // 自 J1991.25 的年数
uniform vec3 uCenter;       // 视线方向（地平系）
uniform vec3 uRight;        // 屏幕向右
uniform vec3 uUp;           // 屏幕向上
uniform float uScale;       // NDC 比例 = 1 / (2·tan(视场角/4))
uniform vec2 uViewport;     // 设备像素
uniform float uDpr;         // 设备像素 / CSS 像素
uniform float uMagLimit;    // 星等上限
uniform float uExtinction;  // 大气消光系数（星等/大气质量），0 = 关闭
uniform float uRefraction;  // 大气折射的气压气温缩放，0 = 关闭
// 以自然夜天亮度为单位的恒星强度 → HDR 缓冲的 cd/m²（没有 HDR 目标时再乘上曝光）
uniform float uIntensityScale;
uniform sampler2D uColorLut;
`;

/** 大气质量（Kasten & Young），与 star-appearance.ts 的 quickExtinction / atmosphere.ts 的 airmass 一致。 */
const AIRMASS_GLSL = `
float quickAirmass(float sinAlt) {
  float h = max(0.0, degrees(asin(clamp(sinAlt, -1.0, 1.0))));
  return max(1.0, 1.0 / (sin(radians(h)) + 0.50572 * pow(h + 6.07995, -1.6364)));
}
`;

/** 一阶周年光行差（恒星 GPU 路径与巡天图像共用，与 astro/stars.ts 的 starApparentApprox 一致）。 */
const ABERRATION_GLSL = `
vec3 aberrate(vec3 n) { return normalize(n + uBeta - dot(uBeta, n) * n); }
`;

/**
 * 大气折射的 GLSL（恒星 GPU 路径与巡天图像共用）：uRefraction 为 0 时原样返回方向。
 * 地平系 (N, Up, E) 的方向 → 已折射的视方向。与 astro/atmosphere.ts 的 refractedDirection 一致。
 */
const REFRACTION_GLSL = `
// Bennett (1982) 折射量（弧度），自变量为视高度角；与 astro/atmosphere.ts 一致
float bennett(float hApp) {
  float d = degrees(hApp);
  return radians((1.02 / tan(radians(d + 10.3 / (d + 5.11)))) / 60.0) * uRefraction;
}

// 真位置 → 视位置：解 h_app = h_true + R(h_app) 的不动点，迭代五次（地平附近误差 < 0.01″）；
// 地平以下按线性衰减撤去折射量。与 refractedDirection() 一致
vec3 refractDir(vec3 d) {
  if (uRefraction <= 0.0) return d;
  float alt = asin(clamp(d.y, -1.0, 1.0));
  float az = atan(d.z, d.x);
  float ha = max(alt, radians(-1.0));
  float r = bennett(ha);
  r = bennett(ha + r);
  r = bennett(ha + r);
  r = bennett(ha + r);
  r = bennett(ha + r);
  if (alt < radians(-1.0)) r *= max(0.0, 1.0 - (radians(-1.0) - alt) / radians(2.0));
  float h = alt + r;
  return vec3(cos(h) * cos(az), sin(h), cos(h) * sin(az));
}
`;

/** GPU 路径：直接读取星表记录，逐星计算视位置（astro/stars.ts 的 starApparentApprox）。 */
export const starVertexGpu = `${HEADER}${RECORD_ATTRIBUTES}${FRAME_UNIFORMS}
out vec2 vUv;
flat out vec3 vColor;
flat out float vFlux;    // 高斯核心的总通量（像素积分后中心亮度 = 通量 / 2πσ²）
flat out float vHalo;    // 光晕振幅
flat out float vSigma;   // 核心 σ（设备像素）
flat out float vHalfPx;  // 精灵半宽（设备像素）

const float PI = 3.14159265358979323846;
const float MAS_PER_RAD = 206264806.24709636;
const float MAG_REFERENCE = 6.5;
const float INTENSITY_GAIN = 32.0;
const float INTENSITY_EXP = 0.45;
const float SIZE_BASE_PX = 1.1;
const float SIZE_EXP = 0.18;
const float MIN_SIZE_PX = 0.6;
const float HALO_EXTENT = 4.0;
const float HALO_GAIN = 20.0;
const float SIGMA_RATIO = 0.6;
const float SIGMA_MIN_PX = 0.4;

${AIRMASS_GLSL}
// 星等（含消光）→ (核心半径 设备像素, 核心亮度, 光晕振幅)。与 starAppearance() 一致
vec3 starAppearance(float mag, float sinAlt) {
  float m = mag + uExtinction * quickAirmass(sinAlt);
  float flux = exp2(-1.3287712379554973 * (m - MAG_REFERENCE)); // 10^(-0.4 (m - 6.5))
  float size = max(MIN_SIZE_PX, SIZE_BASE_PX * pow(flux, SIZE_EXP)) * uDpr;
  float intensity = INTENSITY_GAIN * pow(flux, INTENSITY_EXP);
  float halo = HALO_GAIN * clamp(0.125 - 0.1 * (m - MAG_REFERENCE), 0.0, 0.8);
  return vec3(size, intensity, halo);
}

${ABERRATION_GLSL}
${REFRACTION_GLSL}

void main() {
  float mag = float(aMag) * 0.01 - 4.0;
  if (mag > uMagLimit) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  // 记录里的量化值 → 弧度（float(aRaQ) 的舍入误差 < 0.1″，远小于本路径的像素尺度）
  float ra = float(aRaQ) * (360.0 / 4294967296.0) * (PI / 180.0);
  float dec = float(aDecQ) * (90.0 / 2147483647.0) * (PI / 180.0);
  float cosDec = cos(dec);
  float sinDec = sin(dec);
  float cosRa = cos(ra);
  float sinRa = sin(ra);
  vec3 u0 = vec3(cosDec * cosRa, cosDec * sinRa, sinDec);

  // 自行：沿大圆移动 θ = μ·Δt
  float dt = (aFlags & 1u) != 0u ? uDt1991 : uDt2000;
  vec2 pm = vec2(aPm) / MAS_PER_RAD;
  float mu = length(pm);
  vec3 n = u0;
  if (mu > 0.0) {
    vec3 east = vec3(-sinRa, cosRa, 0.0);
    vec3 north = vec3(-sinDec * cosRa, -sinDec * sinRa, cosDec);
    vec3 dir = (east * pm.x + north * pm.y) / mu;
    float theta = mu * dt;
    n = u0 * cos(theta) + dir * sin(theta);
  }
  // 周年视差：Δn = −ϖ·E⊥
  if (aPlx > 0) {
    float plx = float(aPlx) * 0.1 / MAS_PER_RAD;
    n = normalize(n - plx * (uObsPos - dot(uObsPos, n) * n));
  }
  // 太阳引力光线偏转（一阶）
  float c = dot(n, uSunDir);
  float sin2 = 1.0 - c * c;
  if (sin2 > 1e-6) {
    n = normalize(n + (n - uSunDir * c) * (uDeflectK * (1.0 + c) / (2.0 * sin2)));
  }
  // 一阶光行差：Δn = β − (β·n)n
  n = aberrate(n);

  // 地平系 → （大气折射）→ 屏幕立体投影
  vec3 h = uToHorizon * n;
  vec3 app = starAppearance(mag, h.y); // 消光按真高度角
  h = refractDir(h);
  float w = 1.0 + dot(h, uCenter);
  if (w < 0.05) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec2 ndc = vec2(dot(h, uRight), dot(h, uUp)) * (2.0 / w) * uScale;
  float sigma = max(SIGMA_MIN_PX, SIGMA_RATIO * app.x);
  float halfPx = max(app.x * (1.0 + HALO_EXTENT * app.z / HALO_GAIN), 3.0 * sigma + 0.5);
  // 屏幕外裁剪必须按整颗星（4 个顶点一致）判断：若只裁掉部分顶点，三角形条带会从屏幕中心拉出细长的楔形
  vec2 reach = vec2(2.0 * halfPx) / uViewport;
  if (abs(ndc.x) > 1.0 + reach.x || abs(ndc.y) > 1.0 + reach.y) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec2 corner = vec2((gl_VertexID & 1) != 0 ? 1.0 : -1.0, (gl_VertexID & 2) != 0 ? 1.0 : -1.0);
  ndc += corner * (2.0 * halfPx) / uViewport;
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = corner;
  float bv = float(aBv) * 0.01;
  vColor = textureLod(uColorLut, vec2(clamp((bv + 0.5) / 4.5, 0.0, 1.0), 0.5), 0.0).rgb;
  vFlux = app.y * (2.0 * PI * sigma * sigma) * uIntensityScale;
  vHalo = app.z * uIntensityScale;
  vSigma = sigma;
  vHalfPx = halfPx;
}
`;

/** CPU 精确路径：位置已在地平系用双精度算好，这里只排布精灵。 */
export const starVertexPoints = `${HEADER}
layout(location = 0) in vec2 aNdc;
layout(location = 1) in vec2 aHalf;
layout(location = 2) in vec3 aColor;
layout(location = 3) in vec3 aParams;  // 核心亮度、光晕振幅、核心 σ（设备像素）
uniform vec2 uViewport;
uniform float uIntensityScale;
out vec2 vUv;
flat out vec3 vColor;
flat out float vFlux;
flat out float vHalo;
flat out float vSigma;
flat out float vHalfPx;

void main() {
  if (abs(aNdc.x) > 1.0 + 2.0 * aHalf.x / uViewport.x || abs(aNdc.y) > 1.0 + 2.0 * aHalf.y / uViewport.y) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  vec2 corner = vec2((gl_VertexID & 1) != 0 ? 1.0 : -1.0, (gl_VertexID & 2) != 0 ? 1.0 : -1.0);
  gl_Position = vec4(aNdc + corner * (2.0 * aHalf) / uViewport, 0.0, 1.0);
  vUv = corner;
  vColor = aColor;
  vFlux = aParams.x * (6.283185307179586 * aParams.z * aParams.z) * uIntensityScale;
  vHalo = aParams.y * uIntensityScale;
  vSigma = aParams.z;
  vHalfPx = aHalf.x;
}
`;

/**
 * 恒星精灵：高斯核心 + 随亮度增强的光晕，线性亮度，叠加混合。
 * 核心按像素积分（高斯在像素方块上的积分 = x、y 两个方向的一维积分之积，用 erf 近似），
 * 这样比像素还小的暗星也不会因为采样点落在像素中心之间而丢失亮度：
 * 星心的像素亮度 ≈ 通量 / (2πσ²) = starAppearance 的核心亮度，σ 取下限 0.4 像素时通量 ≈ 亮度。
 */
export const starFragment = `${HEADER}
in vec2 vUv;
flat in vec3 vColor;
flat in float vFlux;
flat in float vHalo;
flat in float vSigma;
flat in float vHalfPx;
out vec4 fragColor;

// erf 的有理函数近似（Abramowitz & Stegun 7.1.26），|误差| < 1.5e-7
float erfApprox(float x) {
  float s = x < 0.0 ? -1.0 : 1.0;
  x = abs(x);
  float t = 1.0 / (1.0 + 0.3275911 * x);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-x * x);
  return s * y;
}

// 单位通量的一维高斯（标准差 σ）在像素 [x − ½, x + ½] 上的积分
float pixelGauss(float x, float sigma) {
  float k = 0.7071067811865476 / sigma;
  return 0.5 * (erfApprox((x + 0.5) * k) - erfApprox((x - 0.5) * k));
}

void main() {
  float r2 = dot(vUv, vUv);
  if (r2 > 1.0) discard;
  float r = sqrt(r2);
  vec2 px = vUv * vHalfPx;
  float core = pixelGauss(px.x, vSigma) * pixelGauss(px.y, vSigma) * vFlux;
  // 光晕：随亮星增强、范围扩大，到精灵边缘平滑归零
  float glow = vHalo * exp(-2.5 * r) * (1.0 - r) * (1.0 - r);
  float a = core + glow;
  fragColor = vec4(vColor * a, a);
}
`;

/** 色调映射：显示值 = 1 − exp(−曝光 × 线性亮度)，曝光由天光亮度决定（见 renderer.ts）。 */
export const toneVertex = `${HEADER}
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0);
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const toneFragment = `${HEADER}
uniform sampler2D uImage;
uniform float uExposure;
in vec2 vUv;
out vec4 fragColor;
// 抖动：打散暗部渐变在 8 位帧缓冲上的色带
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture(uImage, vUv).rgb;
  vec3 d = vec3(1.0) - exp(-c * uExposure);
  d += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  fragColor = vec4(clamp(d, 0.0, 1.0), 1.0);
}
`;

// ---------------------------------------------------------------------------
// 天空背景（HDR）：每个像素反投影得到视线方向，按大气模型（atmosphere.ts 的 skyBrightness）给出天光亮度。
// 晨昏蒙影、月光、地平方向的增亮都在这里逐像素计算；关闭大气时输出 0。
// ---------------------------------------------------------------------------

/** 全屏三角形 + 视线方向（立体投影平面坐标直接线性插值，再反投影，精确）。 */
export const FULLSCREEN_VERTEX = `${HEADER}
uniform vec2 uScale2; // (1/ndcScale, 1/ndcScale)
out vec2 vPlane;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0);
  vPlane = p / uScale2;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const DIR_FROM_PLANE = `
// 立体投影平面坐标 → 单位方向
vec3 dirFromPlane(vec2 z, vec3 c, vec3 r, vec3 u) {
  float rho2 = dot(z, z);
  return normalize(c * (4.0 - rho2) + (r * z.x + u * z.y) * 4.0);
}
`;

/** 天空背景片元着色器（HDR，cd/m²）。 */
export const skyFragment = `${HEADER}
uniform vec3 uCenter;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uSunDir;     // 地平系（真位置）
uniform vec3 uMoonDir;
uniform float uMoonIllum;
uniform float uExtinction;
uniform float uSkyScale;
uniform float uAtmosphere; // 1 = 开启
uniform float uLumMag0;
uniform float uMoonGlow;
in vec2 vPlane;
out vec4 fragColor;
${DIR_FROM_PLANE}

float lum(float mag) { return uLumMag0 * exp2(-1.3287712379554973 * mag); }
float airmassOf(float altDeg) {
  altDeg = clamp(altDeg, 0.0, 90.0);
  return max(1.0, 1.0 / (sin(radians(altDeg)) + 0.50572 * pow(altDeg + 6.07995, -1.6364)));
}
// 双 Henyey–Greenstein 散射相函数，归一化到 90° 处为 1
float scatteringPhase(float cosRho) {
  float hg1 = (1.0 - 0.64) / (12.566370614359172 * pow(1.64 - 1.6 * cosRho, 1.5));
  float hg2 = (1.0 - 0.25) / (12.566370614359172 * pow(1.25 + 1.0 * cosRho, 1.5));
  return min(12.0, (0.5 * hg1 + 0.5 * hg2) / 0.0281730725); // 除以 ρ = 90° 处的值并封顶（与 atmosphere.ts 的 scatteringPhase 一致）
}
// 太阳高度角（度）→ 天顶亮度相对自然夜天光之比的对数（经验曲线）
float twilightLogRatio(float sunAltDeg) {
  if (sunAltDeg >= 0.0) return 7.34 + 0.006 * sunAltDeg;
  if (sunAltDeg >= -14.0) return 0.0413 * sunAltDeg * sunAltDeg + 1.081 * sunAltDeg + 7.34;
  if (sunAltDeg >= -18.0) return (0.3 * (sunAltDeg + 18.0)) / 4.0;
  return 0.0;
}

void main() {
  vec3 d = dirFromPlane(vPlane, uCenter, uRight, uUp);
  float altDeg = degrees(asin(clamp(d.y, -1.0, 1.0)));
  if (uAtmosphere < 0.5) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float x = airmassOf(altDeg);
  float k = uExtinction;
  // 自然夜天光
  vec3 total = vec3(lum(21.7) * (0.7 + 0.3 * x));
  // 月光
  if (uMoonIllum > 0.0 && degrees(asin(clamp(uMoonDir.y, -1.0, 1.0))) >= -0.5) {
    float xm = airmassOf(degrees(asin(clamp(uMoonDir.y, -1.0, 1.0))));
    float scatter = k > 1e-6
      ? (1.0 - exp2(-1.3287712379554973 * k * x)) / (1.0 - exp2(-1.3287712379554973 * k))
      : x; // k → 0 的极限，避免 0/0
    float rhoMoon = acos(clamp(dot(d, uMoonDir), -1.0, 1.0));
    total += uMoonGlow * uMoonIllum * exp2(-1.3287712379554973 * k * xm) * scatter * scatteringPhase(cos(rhoMoon));
  }
  // 晨昏蒙影与白昼
  float sunAltDeg = degrees(asin(clamp(uSunDir.y, -1.0, 1.0)));
  float ratio = exp2(twilightLogRatio(sunAltDeg) * 3.321928094887362);
  float rhoSun = acos(clamp(dot(d, uSunDir), -1.0, 1.0));
  float towardSun = 1.0 + 2.0 * exp(-rhoSun / 0.6981317007977318);
  float horizonBoost = 1.12 / (sin(clamp(radians(altDeg), 0.0, 1.5707963267948966)) + 0.12);
  float twilight = lum(21.7) * (ratio - 1.0) * (towardSun * horizonBoost);
  total += vec3(twilight);
  // 颜色
  float logRatio = log2(ratio) / 3.321928094887362; // = log10(ratio)
  float daylight = clamp((logRatio - 1.0) / 5.0, 0.0, 1.0);
  float warm = clamp(1.0 - daylight, 0.0, 1.0) * clamp((logRatio - 0.5) / 4.0, 0.0, 1.0) * clamp((towardSun - 1.0) / 2.0, 0.0, 1.0);
  vec3 nightColor = vec3(0.72, 0.82, 1.0);
  vec3 dayColor = vec3(0.42, 0.64, 1.0);
  float mixv = mix(nightColor[0], 1.0, warm);
  float mixd = mix(nightColor[1], 0.8, warm);
  vec3 color = vec3(mix(mixv, dayColor[0], daylight), mix(mixd, dayColor[1], daylight), mix(nightColor[2], dayColor[2], daylight));
  fragColor = vec4(total * uSkyScale * color, 1.0);
}
`;

/** 地面片元着色器（显示空间，绘制在色调映射之后、覆盖网格与星座线之上）。 */
export const groundFragment = `${HEADER}
uniform vec2 uScale2;
uniform vec3 uCenter;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uGroundColor;
uniform float uHorizonRad; // 真高度角低于此值的像素为地面（折射开启时约 −34′）
uniform float uEdgeRad;     // 半个像素对应的角度，边缘抗锯齿
in vec2 vPlane;
out vec4 fragColor;
${DIR_FROM_PLANE}

void main() {
  vec3 d = dirFromPlane(vPlane, uCenter, uRight, uUp);
  float alt = asin(clamp(d.y, -1.0, 1.0));
  float cover = 1.0 - smoothstep(uHorizonRad - uEdgeRad, uHorizonRad + uEdgeRad, alt);
  if (cover <= 0.0) discard;
  // 向下越深越暗
  float depth = clamp(-alt / 1.5707963267948966, 0.0, 1.0);
  vec3 col = uGroundColor * (1.0 - 0.6 * depth);
  fragColor = vec4(col, cover);
}
`;

/** 线段（显示空间）：每条线段 6 个顶点，顶点带屏幕空间方向与侧向，按像素宽度加粗，两端各延长同样距离。 */
export const lineVertex = `${HEADER}
layout(location = 0) in vec2 aPos;   // NDC
layout(location = 1) in vec2 aDir;   // 像素空间单位方向
layout(location = 2) in float aSide; // -1 / +1
layout(location = 3) in float aAlpha;
layout(location = 4) in float aEnd;  // 线段起点 -1 / 终点 +1
uniform vec2 uViewport;
uniform float uHalfWidthPx;
uniform float uExtendPx; // 向两侧及两端延长的像素数（≥ 半宽，含抗锯齿边带）
out float vSide;
out float vAlpha;
void main() {
  vec2 px = aPos * uViewport * 0.5;
  vec2 n = vec2(-aDir.y, aDir.x) * (uExtendPx * aSide);
  vec2 q = px + n + aDir * (uExtendPx * aEnd);
  gl_Position = vec4(q / (uViewport * 0.5), 0.0, 1.0);
  vSide = aSide;
  vAlpha = aAlpha;
}
`;

export const lineFragment = `${HEADER}
uniform vec3 uColor;
uniform float uHalfWidthPx;
uniform float uExtendPx;
in float vSide;
in float vAlpha;
out vec4 fragColor;
void main() {
  // vSide 在四边形上线性插值，乘以延长度即到中心线的有向距离（像素）
  float dist = abs(vSide * uExtendPx);
  float cover = clamp(uHalfWidthPx - dist + 0.5, 0.0, 1.0);
  fragColor = vec4(uColor, cover * vAlpha);
}
`;

// ---------------------------------------------------------------------------
// 太阳、月亮与行星（HDR）：每个天体一个屏幕对齐的四边形，片元里按圆面坐标着色。
// 输出预乘 alpha：圆面不透明（遮住背后的星），光晕相加；混合函数 ONE, ONE_MINUS_SRC_ALPHA。
// ---------------------------------------------------------------------------

/** 每个天体 16 个 float 的实例数据，见 src/render/bodies.ts。 */
export const BODY_INSTANCE_FLOATS = 16;

export const bodyVertex = `${HEADER}
layout(location = 0) in vec2 aCenter;   // NDC
layout(location = 1) in vec2 aHalf;     // 四边形半宽（NDC）
layout(location = 2) in vec3 aDiscPx;   // 圆面半径 x、y 与光晕范围（设备像素）
layout(location = 3) in vec3 aSunDir;   // 视图标架（右、上、朝向观测者）中指向太阳的方向
layout(location = 4) in float aLum;     // 圆面亮度（cd/m²，满相位）
layout(location = 5) in float aHalo;    // 光晕振幅（cd/m²）
layout(location = 6) in vec3 aColor;    // 颜色
layout(location = 7) in float aKind;    // 0 太阳 1 月亮 2 行星
uniform vec2 uViewport;
out vec2 vOffset;                       // 相对圆面中心的像素偏移
flat out vec3 vDiscPx;
flat out vec3 vSunDir;
flat out float vLum;
flat out float vHalo;
flat out vec3 vColor;
flat out float vKind;
void main() {
  vec2 corner = vec2((gl_VertexID & 1) != 0 ? 1.0 : -1.0, (gl_VertexID & 2) != 0 ? 1.0 : -1.0);
  gl_Position = vec4(aCenter + corner * aHalf, 0.0, 1.0);
  vOffset = corner * aHalf * uViewport * 0.5;
  vDiscPx = aDiscPx;
  vSunDir = aSunDir;
  vLum = aLum;
  vHalo = aHalo;
  vColor = aColor;
  vKind = aKind;
}
`;

export const bodyFragment = `${HEADER}
in vec2 vOffset;
flat in vec3 vDiscPx;
flat in vec3 vSunDir;
flat in float vLum;
flat in float vHalo;
flat in vec3 vColor;
flat in float vKind;
out vec4 fragColor;

void main() {
  vec2 q = vOffset / vDiscPx.xy;
  float r = length(q);
  vec3 col = vec3(0.0);
  float alpha = 0.0;
  // 圆面（边缘按 0.75 像素抗锯齿）
  float edge = 0.75 / min(vDiscPx.x, vDiscPx.y);
  float cov = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r);
  if (cov > 0.0) {
    float mu = sqrt(max(0.0, 1.0 - r * r));
    float shade;
    if (vKind < 0.5) {
      shade = 1.0 - 0.6 * (1.0 - mu); // 太阳：临边昏暗
    } else {
      // 兰伯特球：法线 (q.x, q.y, mu)，照亮方向 aSunDir
      shade = max(0.0, dot(vec3(q, mu), vSunDir)) * (0.85 + 0.15 * mu);
    }
    // 亚像素圆面：亮度按圆面覆盖的像素面积比例折算
    float area = 3.14159265 * vDiscPx.x * vDiscPx.y;
    float clampCov = min(1.0, area);
    col += vColor * vLum * shade * clampCov;
    alpha = cov;
  }
  // 光晕：与恒星精灵相同的形式
  if (vHalo > 0.0) {
    float rho = length(vOffset) / vDiscPx.z;
    if (rho < 1.0) {
      float g = exp(-2.5 * rho) * (1.0 - rho) * (1.0 - rho);
      col += vColor * vHalo * g;
    }
  }
  fragColor = vec4(col, alpha);
}
`;

// ---------------------------------------------------------------------------
// HiPS 巡天图像（HDR）：瓦片网格顶点为 ICRS 方向，顶点着色器转到地平系并做同一个立体投影；
// 彩色巡天 JPEG 是面向显示的合成图，像素值直接当作线性亮度比例，乘以增益后叠加到天光上。
// ---------------------------------------------------------------------------

export const hipsVertex = `${HEADER}
layout(location = 0) in vec3 aDir; // ICRS
layout(location = 1) in vec2 aUv;
uniform mat3 uToHorizon;
uniform vec3 uCenter;
uniform vec3 uRight;
uniform vec3 uUp;
uniform float uScale;
uniform float uRefraction;
uniform vec3 uBeta;
uniform float uExtinction;
out vec2 vUv;
out float vExt; // 大气消光的透过率（按顶点处的真高度角）
${AIRMASS_GLSL}
${ABERRATION_GLSL}
${REFRACTION_GLSL}
void main() {
  // 与恒星走同一套视位置修正：周年光行差（在整个视场里变化极缓，逐顶点计算即可）、
  // 再转到地平系做大气折射。顶点之间线性插值，瓦片内折射量变化平滑
  vec3 h = uToHorizon * aberrate(aDir);
  vExt = exp2(-1.3287712379554973 * uExtinction * quickAirmass(h.y));
  h = refractDir(h);
  float w = max(1e-4, 1.0 + dot(h, uCenter));
  vec2 ndc = vec2(dot(h, uRight), dot(h, uUp)) * (2.0 / w) * uScale;
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv;
}
`;

export const hipsFragment = `${HEADER}
uniform sampler2D uTex;
uniform float uGain;   // 像素值 1.0 对应的亮度（cd/m²）
uniform float uFloor;  // 底噪阈值：低于它的像素（巡天里的暗星点与噪声）归零
uniform float uGamma;  // 提亮延展结构的幂指数
in vec2 vUv;
in float vExt;
out vec4 fragColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  c = pow(max(c - uFloor, vec3(0.0)) / (1.0 - uFloor), vec3(uGamma));
  // 与恒星一样经大气消光：地平附近图像按大气质量变暗
  fragColor = vec4(c * (uGain * vExt), 1.0);
}
`;
