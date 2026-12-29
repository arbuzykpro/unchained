// Draws the app icon (an open ring) as a 256px PNG.
import { deflateSync, crc32 } from "node:zlib"; import { writeFileSync } from "node:fs";
const N=256, raw=Buffer.alloc((N*4+1)*N);
for(let y=0;y<N;y++)for(let x=0;x<N;x++){let a=[0,0,0,0];for(let s=0;s<16;s++){const X=x+(s%4+.5)/4,Y=y+((s>>2)+.5)/4,dx=X-128,dy=Y-128,r=Math.hypot(dx,dy),t=Math.atan2(dy,dx);
 const qx=Math.max(Math.abs(dx)-68,0),qy=Math.max(Math.abs(dy)-68,0);if(Math.hypot(qx,qy)>56)continue;
 const c=r>48&&r<78&&Math.abs(t+.35)>.62?[240,246,242]:[23,105,78];a[0]+=c[0];a[1]+=c[1];a[2]+=c[2];a[3]++;}
 const o=y*(N*4+1)+1+x*4;if(a[3]){for(let i=0;i<3;i++)raw[o+i]=a[i]/a[3];raw[o+3]=a[3]*255/16;}}
const ch=(t,d)=>{const l=Buffer.alloc(4),c=Buffer.alloc(4),b=Buffer.concat([Buffer.from(t),d]);l.writeUInt32BE(d.length);c.writeUInt32BE(crc32(b));return Buffer.concat([l,b,c]);};
const h=Buffer.alloc(13);h.writeUInt32BE(N,0);h.writeUInt32BE(N,4);h[8]=8;h[9]=6;
writeFileSync("icon.png",Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),ch("IHDR",h),ch("IDAT",deflateSync(raw)),ch("IEND",Buffer.alloc(0))]));
