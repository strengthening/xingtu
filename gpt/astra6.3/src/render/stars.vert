#version 300 es
precision highp float;
layout(location=0) in vec3 hi;
layout(location=1) in vec3 lo;
layout(location=2) in vec3 motion;
layout(location=3) in vec3 photo;
uniform vec3 origin,beta,earth,up,centerHi,centerLo;
uniform mat3 camera;
uniform vec2 size;
uniform float s,years,air,ground,limit,dpr,bend,light;
out vec3 color;
out float flux;
out float diameter;
out float core;
vec3 blackbody(float bv){
 float b=.92*clamp(bv,-.4,2.);
 float t=46.*(1./(b+1.7)+1./(b+.62));
 vec3 c;
 c.r=t<66.?1.:1.29294*pow(max(t-60.,1.),-.1332);
 c.g=t<66.?.39008*log(t)-.63184:1.12989*pow(max(t-60.,1.),-.0755);
 c.b=t>=66.?1.:.54321*log(max(1.,t-10.))-1.19625;
 return clamp(c,0.,1.);
}
void main(){
 // Accumulate the tangent displacement relative to the split boresight before
 // rounding to absolute coordinates. Translation is parallel to camera Z.
 vec3 dp=lo+motion*years-origin*photo.x;
 vec3 a=hi+dp;
 float len=length(a);
 vec3 n=a/len;
 float d=dot(n,earth);
 dp+=len*(bend*(earth-n*d)/max(1e-6,1.+d)+beta*(1.+.5*dot(n,beta)));
 vec3 diff=(hi-centerHi)+(dp-centerLo);
 vec3 p=diff*camera;
 float m=length(hi+dp);
 float alt=dot(up,hi+dp)/m;
 float denom=m+1.+p.z;
 if(denom<1e-5 || (ground>.5 && alt<0.)){
  gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;
 }
 gl_Position=vec4(p.xy*(2.*s/size)/denom,0.,1.);
 float extinction=air*(.18/(max(.035,abs(alt))+.024)+light);
 float mag=photo.y+extinction;
 float gain=limit-7.5;
 float b=mag-.68*gain;
 float strength=clamp((6.6-b)/6.6,0.,1.2);
 flux=smoothstep(-.15,1.1,limit-mag)*(.26+.74*(1.-smoothstep(3.2,7.8,b)));
 core=.64+2.12*pow(strength,1.7)+.18*(1.-smoothstep(4.,7.,b));
 diameter=ceil((core*(5.+strength*14.))*dpr)/dpr;
 gl_PointSize=diameter*dpr;
 color=photo.z==99.?vec3(1.):blackbody(photo.z);
}
