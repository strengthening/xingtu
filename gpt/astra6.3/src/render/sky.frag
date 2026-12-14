#version 300 es
precision highp float;
precision highp sampler2DArray;
out vec4 outColor;
uniform vec2 size;
uniform float s, air, galaxy, ground, phase;
uniform mat3 view, horizon;
uniform vec3 sun, moon, beta, earth;
uniform float bend;
uniform int order;
uniform ivec2 lookup[128];
uniform sampler2DArray sky;

vec3 hips(vec3 r) {
 float t=mod(atan(r.y,r.x)*0.63661977237+4.,4.);
 float z=clamp(r.z,-1.,1.);
 int face;
 vec2 xy;
 if(abs(z)<=2./3.){
   float a=t+.5-z*.75,b=t+.5+z*.75;
   int i=int(floor(a)),j=int(floor(b));
   face=i==j?(i%4)+4:i<j?i%4:j%4+8;
   xy=vec2(fract(b),1.-fract(a));
 }else{
   float h=sqrt(3.*(1.-abs(z)));
   vec2 q=vec2(fract(t),1.-fract(t))*h;
   face=int(t)+(z>0.?0:8);
   xy=z>0.?1.-q.yx:q;
 }
 xy=clamp(xy,vec2(0.),vec2(.99999988));
 if(order>0){
   vec2 cell=xy*float(1<<order);
   ivec2 c=ivec2(cell);
   int id=face;
   for(int i=order-1;i>=0;--i)id=4*id+((c.x>>i)&1)+2*((c.y>>i)&1);
   for(int j=0;j<32;++j){
     ivec2 pair=lookup[(id+j)%128];
     if(pair.x<0)break;
     if(pair.x==id)return texture(sky,vec3(fract(cell.yx),float(pair.y))).rgb;
   }
 }
 return texture(sky,vec3(xy.yx,float(face))).rgb;
}
float hash(float n){return fract(sin(mod(n, 6283.1853)*17.13)*17923.523);}
float ridge(float x,float n){
 float a=fract(x*n);
 float cell=floor(x*n);
 return mix(hash(cell),hash(mod(cell+1.,n)),smoothstep(0.,1.,a));
}
float heightAt(float x) {
 return .55*ridge(x,22.)+.24*ridge(x,48.)+.13*ridge(x,105.)+.065*ridge(x,222.)+.04*ridge(x,500.)+.026*ridge(x,1190.)+.01*ridge(x,2300.);
}
vec3 terrain(vec3 ray,vec3 col){
 float a=atan(ray.y,ray.x)/6.2831853+.5;
 float y=-ray.z;
 float aa=max(.00008,1.8/s);
 float farHill=.069*heightAt(a);
 float mid=.083*heightAt(fract(a+.43))+.024;
 float near=.105*heightAt(fract(a+.61))+.052;
 float x=a*1640.;
 float tree=hash(floor(x));
 near-=max(0.,1.-abs(fract(x)-.5)*2.6)*(.003+.012*tree)*(.82+.18*cos(y*2700.));
 col=mix(col,vec3(.083,.147,.215),smoothstep(farHill-aa,farHill+aa,y));
 col=mix(col,vec3(.043,.087,.135),smoothstep(mid-aa,mid+aa,y));
 col=mix(col,vec3(.014,.032,.062),smoothstep(near-aa,near+aa,y));
 return mix(col,vec3(.009,.018,.038),smoothstep(.04,.22,y));
}
void main(){
 vec2 screen=(gl_FragCoord.xy-size*.5)/s;
 float q=2./(1.+dot(screen,screen));
 vec3 r=view*vec3(screen*q,q-1.);
 float h=ground>.5?max(0.,r.z):abs(r.z);
 float day=smoothstep(-.25,.25,sun.z);
 float light=phase*smoothstep(-.05,.3,moon.z);
 vec3 col=mix(vec3(.017,.032,.081),vec3(.045,.094,.178),exp(-h*3.));
 float sd=max(0.,dot(r,sun)),md=max(0.,dot(r,moon));
 float low=exp(-h*7.);
 if(galaxy>0. && (r.z>=0.||ground<.5)){
   vec3 p=horizon*r;
   float d=dot(p,earth);
   vec3 u=normalize(p-beta-bend*(earth-p*d)/max(.000001,1.+d));
   vec3 tex=hips(u);
   float l=dot(tex,vec3(.34,.42,.24));
   vec3 milky=mix(tex, l*vec3(.63,.81,1.2),.58);
   col+=galaxy*max(vec3(0.),milky-.035)*(.89+.10*l)*(1.-low*.55*air);
 }
 col+=air*(vec3(.05,.134,.223)*exp(-h*4.)+vec3(.20,.23,.24)*exp(-h*13.));
 col+=air*day*(vec3(.026,.075,.155)+vec3(.22,.175,.13)*pow(sd,6.));
 col+=air*light*(vec3(.085,.11,.17)+vec3(.33,.38,.52)*pow(md,16.));
 col+=air*vec3(.55,.26,.11)*exp(-h*6.)*pow(sd,4.)*exp(-abs(sun.z)*5.);
 if(ground>.5 && r.z<0.) col=terrain(r,col);
 float noise=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
 outColor=vec4(col+(noise-.5)*.009,1.);
}
