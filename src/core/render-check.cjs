'use strict';
// Independently decode Blender's fixed PNG profile and reject partial or blank renders.
const {inflateSync,crc32}=require('node:zlib');
const {fs,check,stamp,resolveChecked,hash}=require('./files.cjs');
function checkRender(file,size){
  check([512,768,1024].includes(size)&&stamp(resolveChecked(file,'file')).bytes<8*1024**2,'Invalid preview dimensions or file size');
  const data=fs.readFileSync(file),parts=[];
  check(data.toString('hex',0,8)==='89504e470d0a1a0a','Invalid preview PNG');
  let end=false,i=8;
  while(i<data.length){
    const n=data.readUInt32BE(i),key=data.toString('ascii',i+4,i+8),j=i+8;
    check(j+n+4<=data.length&&crc32(data.subarray(i+4,j+n))===data.readUInt32BE(j+n),'Damaged preview PNG');
    if(i===8)check(key==='IHDR'&&n===13&&data.readUInt32BE(j)===size&&data.readUInt32BE(j+4)===size&&data.toString('hex',j+8,j+13)==='0806000000','Unsupported preview PNG');
    if(key==='IDAT')parts.push(data.subarray(j,j+n));
    i=j+n+4;if(key==='IEND'){end=true;break}
  }
  check(end&&i===data.length&&parts.length,'Incomplete PNG');
  const stride=size*4,length=size*(stride+1);
  const pixels=inflateSync(Buffer.concat(parts),{maxOutputLength:length});
  check(pixels.length===length,'Unexpected pixel count');
  let visible=0;
  for(let y=0;y<size;y++){
    const row=y*(stride+1),filter=pixels[row];check(filter<=4,'Unexpected filter');
    for(let x=3;x<stride;x+=4){
      const pos=row+1+x,l=x>=4?pixels[pos-4]:0,up=y?pixels[pos-stride-1]:0,diag=x>=4&&y?pixels[pos-stride-5]:0;
      let adjust=0;
      if(filter===1)adjust=l;
      if(filter===2)adjust=up;
      if(filter===3)adjust=(l+up)>>1;
      if(filter===4){
        const mid=l+up-diag,a=Math.abs(mid-l),b=Math.abs(mid-up),c=Math.abs(mid-diag);
        adjust=a<=b&&a<=c?l:b<=c?up:diag;
      }
      pixels[pos]=(pixels[pos]+adjust)&255;
      if(pixels[pos]>8)visible++;
    }
  }
  check(visible>size,'No visible surface was rendered. Try another view.');
  return {visible,bytes:data.length,hash:hash(data)};
}
module.exports={checkRender};

