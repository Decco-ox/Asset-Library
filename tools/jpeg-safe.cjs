'use strict';
// Strip optional identifying JPEG metadata without re-encoding pixels.
// The Hart House raster uses baseline/progressive JPEG with a standard JFIF
// header. Refuse unfamiliar colour-management markers instead of changing colour.
function cleanJpeg(bytes) {
  if(!Buffer.isBuffer(bytes)||bytes.length<4||bytes.readUInt16BE(0)!==0xffd8)throw Error('Not a JPEG');
  const parts=[bytes.subarray(0,2)];
  let p=2,removed=0,scans=0;
  while(p<bytes.length){
    const start=p;
    if(bytes[p++]!==0xff)throw Error('Invalid JPEG marker');
    while(p<bytes.length&&bytes[p]===0xff)p++;
    if(p>=bytes.length)throw Error('Truncated JPEG marker');
    const marker=bytes[p++];
    if(marker===0xd9){
      if(!scans||p!==bytes.length)throw Error('Unexpected JPEG trailing data');
      parts.push(bytes.subarray(start,p));return {data:Buffer.concat(parts),removed,scans};
    }
    if(marker===0||marker===0xd8||(marker>=0xd0&&marker<=0xd7)||p+2>bytes.length)throw Error('Unexpected JPEG marker');
    const length=bytes.readUInt16BE(p),end=p+length;
    if(length<2||end>bytes.length)throw Error('Invalid JPEG segment length');
    const payload=bytes.subarray(p+2,end);
    if(marker===0xe0){
      if(payload.length!==14||payload.subarray(0,5).toString('latin1')!=='JFIF\0'||payload[12]!==0||payload[13]!==0)throw Error('Unreviewed JPEG APP0 metadata');
      parts.push(bytes.subarray(start,end));
    }else if(marker===0xe1||marker===0xed||marker===0xfe){
      // EXIF/XMP, Photoshop metadata and comments are unnecessary for our generated textures.
      removed++;
    }else if(marker>=0xe0&&marker<=0xef){
      throw Error('Unreviewed JPEG application metadata');
    }else parts.push(bytes.subarray(start,end));
    p=end;
    if(marker===0xda){
      scans++;
      const dataStart=p;
      while(p<bytes.length){
        if(bytes[p]!==0xff){p++;continue}
        const mark=p;while(p<bytes.length&&bytes[p]===0xff)p++;
        if(p>=bytes.length)throw Error('Truncated JPEG scan');
        const next=bytes[p++];
        if(next===0||next>=0xd0&&next<=0xd7)continue;
        p=mark;break;
      }
      parts.push(bytes.subarray(dataStart,p));
    }
  }
  throw Error('JPEG missing end marker');
}
module.exports={cleanJpeg};
