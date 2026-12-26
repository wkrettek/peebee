import {spawnSync} from 'node:child_process'
const f=process.argv[2],W=20
const ff=a=>spawnSync('ffmpeg',['-nostdin','-v','error',...a],{maxBuffer:1<<30}).stdout
const band=y=>ff(['-i',f,'-map','0:v:0','-fps_mode','passthrough','-vf',`scale=in_range=auto:out_range=tv,format=gray,crop=iw:ih*0.08:0:ih*${y},scale=20:1:flags=area`,'-f','rawvideo','-pix_fmt','gray','-'])
const rd=(p,o)=>{const w=p[o],k=p[o+1];if(w-k<90)return -1;const m=(w+k)/2;let g=0,q=0;for(let i=0;i<16;i++){const v=p[o+2+i]>m?1:0;g=g*2+v;q^=v<<(i&1)}if((p[o+18]>m?1:0)!==(q&1)||(p[o+19]>m?1:0)!==(q>>1&1))return -2;let n=g;for(let s=1;s<16;s<<=1)n^=n>>s;return n&0xffff}
const a=band(.138),b=band(.782);let ok=0,bad=0,torn=0;for(let i=0;i*W<a.length;i++){const x=rd(a,i*W),y=rd(b,i*W);if(x!==y)torn++;x===i?ok++:bad++}
const pc=ff(['-i',f,'-map','0:a:0','-ar','48000','-ac','1','-f','s16le','-']),R=48000,x=new Float64Array(pc.length>>1);for(let i=0;i<x.length;i++)x[i]=pc.readInt16LE(i*2)
const M=Math.round(.06*R),ch=Float64Array.from({length:M},(_,i)=>{const t=i/R;return Math.sin(Math.PI*t/.06)**2*Math.sin(2*Math.PI*(600*t+3400/.12*t*t))})
const off=[];let num=0;for(let s=1;s*R+R<=x.length;s++){let best=0,at=0;for(let d=-4800;d<=4800;d++){let c=0;for(let i=0;i<M;i+=3)c+=x[s*R+d+i]*ch[i];if(c>best){best=c;at=d}}off.push(at/48);const pw=(o,h)=>{let c=0,z=0;for(let i=0;i<900;i++){c+=x[o+i]*Math.cos(2*Math.PI*h*i/R);z+=x[o+i]*Math.sin(2*Math.PI*h*i/R)}return c*c+z*z};let v=0;for(let k=0;k<16;k++){const o=s*R+at+Math.round((.1+.025*k)*R)+150;v=v*2+(pw(o,2400)>pw(o,1200)?1:0)}if(v===s)num++}
console.log(f.padEnd(14),`frames ${ok} ok ${bad} bad ${torn} torn; marks ${off.length}, numbers right ${num}, offset ms ${Math.min(...off).toFixed(2)}..${Math.max(...off).toFixed(2)}`)
