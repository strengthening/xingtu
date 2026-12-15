// 天文常数（IAU 2009 / SOFA 采用值；与 VSOP87 的单位约定一致）。

/** 天文单位（km）。 */
export const AU_KM = 149_597_870.7;
/** 光速（km/s）。 */
export const C_KM_S = 299_792.458;
/** 光速（AU/天）。 */
export const C_AU_PER_DAY = 173.144632674;
/** 光速（AU/儒略年）。 */
export const C_AU_PER_YEAR = C_AU_PER_DAY * 365.25;
/** 一儒略年的秒数。 */
export const SECONDS_PER_YEAR = 31_557_600;
/** 一弧度对应的角秒数。 */
export const ARCSEC_PER_RAD = 206_264.806_247_096_36;
/** 千分之一角秒（mas）→ 弧度。 */
export const MAS_PER_RAD = ARCSEC_PER_RAD * 1000;
/** km/s → AU/儒略年。 */
export const KMS_TO_AU_PER_YEAR = SECONDS_PER_YEAR / AU_KM;
/** 太阳引力常数 GM（km³/s²），DE 历书采用值。 */
export const GM_SUN = 1.327_124_400_41e11;
/** 4GM☉/c²（AU）：太阳光线引力偏转的强度（在太阳边缘约 1.75″）。 */
export const SUN_LIGHT_DEFLECTION_AU = (4 * GM_SUN) / C_KM_S ** 2 / AU_KM;
/** WGS84 长半轴（km）。 */
export const WGS84_A_KM = 6378.137;
/** WGS84 扁率。 */
export const WGS84_FLATTENING = 1 / 298.257_223_563;
/** 地球自转角速度相对太阳日的比值（IAU 2000 决议 B1.8 的 ERA 率减 1）。 */
export const SIDEREAL_RATE = 1.002_737_811_911_354_6; // 1.00273781191135448 的最近双精度值
/** J2000 黄赤交角（弧度），IAU 1976 / FK5。 */
export const OBLIQUITY_J2000 = 84381.448 / ARCSEC_PER_RAD;
/** 每平方角分的平方角秒数等辅助值在各自模块内给出。 */

/** cd/m² ↔ 星等/平方角秒：L = 10.8e4 · 10^(−0.4·m)。 */
export const LUMINANCE_PER_MAG0 = 108_000;
