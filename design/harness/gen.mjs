import {writeFileSync} from 'node:fs'
const [,,out,frames,fps]=process.argv,N=+frames,W=20
// 20 cells: 2 anchors, 16 bit frame (gray code), 2 parity ; row repeated below by ffmpeg
const b=Buffer.alloc(N*W);for(let f=0;f<N;f++){const g=f^(f>>1);let p=0;b[f*W]=235;b[f*W+1]=16;for(let i=0;i<16;i++){const v=g>>(15-i)&1;p^=v<<(i&1);b[f*W+2+i]=v?235:16}b[f*W+18]=p&1?235:16;b[f*W+19]=p>>1&1?235:16}
writeFileSync(out,b)
