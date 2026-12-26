// marks: chirp 60 ms at each second s, then 16 FSK bits of 25 ms, pilot 220 Hz throughout
import {writeFileSync} from 'node:fs'
const [,,out,secs]=process.argv,R=48000,L=+secs,b=Buffer.alloc(L*R*2)
for(let i=0,ph=0;i<L*R;i++){const s=Math.floor(i/R),t=i/R-s;let v=1500*Math.sin(2*Math.PI*220*i/R)
 if(t<.06){const w=Math.sin(Math.PI*t/.06)**2;v+=14000*w*Math.sin(2*Math.PI*(600*t+(4000-600)/(2*.06)*t*t))}
 else if(t>=.1&&t<.5){const k=Math.floor((t-.1)/.025),bit=s>>(15-k)&1;ph+=2*Math.PI*(bit?2400:1200)/R;v+=6000*Math.sin(ph)}
 b.writeInt16LE(Math.round(v),i*2)}
writeFileSync(out,b)
