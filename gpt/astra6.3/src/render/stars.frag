#version 300 es
precision highp float;
in vec3 color;
in float flux;
in float diameter;
in float core;
out vec4 outColor;
void main(){
 vec2 q=(gl_PointCoord-.5)*diameter/core;
 float r=length(q);
 float halo=smoothstep(.65,2.1,core);
 float glow=.33*exp(-r*.60)+.08*exp(-r*.24);
 float flare=exp(-min(abs(q.x),abs(q.y))*7.)*exp(-r*.47);
 vec3 c=mix(color,vec3(1.),.37)*1.42*exp(-r*r*1.26)+
 color*halo*(glow+.58*flare)*(1.-smoothstep(.35,.5,length(gl_PointCoord-.5)));
 outColor=vec4(flux*c,1.);
}
