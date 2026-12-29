// Silent VP8 keyframes. Each frame has an explicit timestamp, independent of GPU speed.
function uint(n,bytes=1){
  if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid WebM value')
  while(n>=256**bytes)bytes++
  const data=new Uint8Array(bytes)
  for(let i=bytes-1;i>=0;i--){data[i]=n&255;n=Math.floor(n/256)}
  return data
}
function length(n){
  let bytes=1
  while(n>=2**(7*bytes)-1)bytes++
  return uint(n+2**(7*bytes),bytes)
}
function ebml(key,...payload){
  const item=new Blob(payload)
  return new Blob([uint(key),length(item.size),item])
}
const num=(k,v)=>ebml(k,uint(v))
const text=(k,v)=>ebml(k,new TextEncoder().encode(v))
export async function vp8(canvas,quality=.9){
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',quality))
  if(!blob)throw Error('The frame could not be encoded.')
  const bytes=new Uint8Array(await blob.arrayBuffer()),v=new DataView(bytes.buffer)
  if(bytes.length>=24&&v.getUint32(0)===0x52494646&&v.getUint32(8)===0x57454250){
    for(let pos=12;pos+8<=bytes.length;){
      const n=v.getUint32(pos+4,true),start=pos+8
      if(n<1||start+n>bytes.length)break
      if(v.getUint32(pos)===0x56503820&&n>10&&!(bytes[start]&1)&&v.getUint16(start+6,true)===canvas.width&&v.getUint16(start+8,true)===canvas.height)return bytes.subarray(start,start+n)
      pos=start+n+(n&1)
    }
  }
  throw Error('This viewer could not encode a VP8 frame.')
}
export async function webm(frames,width,height,fps){
  const header=ebml(0x1a45dfa3,num(0x4286,1),num(0x42f7,1),num(0x42f2,4),num(0x42f3,8),text(0x4282,'webm'),num(0x4287,2),num(0x4285,2))
  const duration=new Uint8Array(8)
  new DataView(duration.buffer).setFloat64(0,frames.length*1000/fps)
  const info=ebml(0x1549a966,num(0x2ad7b1,1000000),text(0x4d80,'Asset Library'),text(0x5741,'Asset Library'),ebml(0x4489,duration))
  const track=ebml(0x1654ae6b,ebml(0xae,num(0xd7,1),num(0x73c5,1),num(0x83,1),num(0x9c,0),num(0x23e383,Math.round(1e9/fps)),text(0x86,'V_VP8'),ebml(0xe0,num(0xb0,width),num(0xba,height))))
  const clusters=[],cues=[]
  let offset=info.size+track.size
  for(let n=0;n<frames.length;n+=fps){
    const time=Math.round(n*1000/fps),blocks=[]
    for(let k=n;k<Math.min(n+fps,frames.length);k++){
      const ms=Math.round(k*1000/fps)-time
      blocks.push(ebml(0xa3,Uint8Array.of(0x81,ms>>8,ms&255,0x80),frames[k]))
    }
    const cluster=ebml(0x1f43b675,num(0xe7,time),...blocks)
    cues.push(ebml(0xbb,num(0xb3,time),ebml(0xb7,num(0xf7,1),num(0xf1,offset))))
    offset+=cluster.size;clusters.push(cluster)
  }
  const out=new Blob([header,ebml(0x18538067,info,track,...clusters,ebml(0x1c53bb6b,...cues))])
  return new Uint8Array(await out.arrayBuffer())
}

