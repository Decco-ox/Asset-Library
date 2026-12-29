'use strict';
// Material compatibility copies only. The source store is never a write destination.
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const {fs,path,at,check,hash,writeNew,fresh,enough,resolveChecked,stamp,verify}=require('./files.cjs');
const version='MikkTSpace 1.1.1',limit=192*1024**2;
const warning='MESH_PRIMITIVE_GENERATED_TANGENT_SPACE';
const expected=r=>r.ext==='glb'&&!r.info.invalid&&r.state!=='incomplete'&&r.info.validation?.messages?.some(x=>x.code===warning);
const sizes={5120:1,5121:1,5122:2,5123:2,5125:4,5126:4},dims={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
function documentOf(data){
  check(data.length>=32&&data.length<=limit&&data.toString('ascii',0,4)==='glTF'&&data.readUInt32LE(4)===2&&data.readUInt32LE(8)===data.length,'Choose a supported GLB 2.0 file');
  const jsonSize=data.readUInt32LE(12),begin=28+jsonSize;
  check(jsonSize>0&&jsonSize<=24*1024**2&&begin<=data.length&&data.readUInt32LE(16)===0x4e4f534a&&data.readUInt32LE(begin-4)===0x004e4942&&data.readUInt32LE(begin-8)===data.length-begin,'Expected one embedded binary chunk');
  const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(20,20+jsonSize)),(k,v)=>{
    if(typeof v==='number')check(Number.isFinite(v)&&(!Number.isInteger(v)||Number.isSafeInteger(v)),'Unsupported number in GLB metadata');return v;
  });
  const bin=data.subarray(begin);
  check(doc.asset?.version==='2.0'&&doc.buffers?.length===1&&!doc.buffers[0].uri&&doc.buffers[0].byteLength<=bin.length&&bin.length-doc.buffers[0].byteLength<4&&!(doc.images||[]).some(i=>i.uri&&!i.uri.startsWith('data:')),'Choose a self-contained GLB');
  check(!(doc.extensionsRequired||[]).some(k=>/draco|meshopt|quantization/i.test(k)),'Compressed or quantized input needs a separate conversion');
  return {doc,bin};
}
function accessor(doc,bin,n){
  const a=doc.accessors[n],view=doc.bufferViews[a?.bufferView];
  check(a&&view&&view.buffer===0&&!a.sparse&&!view.extensions&&!a.extensions,'Unsupported accessor or compressed data');
  const width=sizes[a.componentType]*dims[a.type],stride=view.byteStride||width,start=(view.byteOffset||0)+(a.byteOffset||0);
  const end=start+stride*(a.count-1)+width;
  check(Number.isSafeInteger(a.count)&&a.count>0&&a.count<=3000000&&width>0&&Number.isSafeInteger(stride)&&stride>=width&&stride<=252&&Number.isSafeInteger(start)&&start>=0&&end<=bin.length&&end<=(view.byteOffset||0)+view.byteLength,'Accessor range exceeds processing budget');
  return {a,width,offset:k=>start+stride*k};
}
function generate(data){
  const {generateTangents}=require('../vendor/mikktspace');
  const {doc,bin}=documentOf(data),parts=[bin];
  const report={tool:version,meshes:0,triangles:0,vertices:0,seamVertices:0,fallbackCorners:0,originalBinary:hash(bin),source:hash(data)};
  let length=bin.length;
  const append=(bytes,access,target=34962)=>{
    const view={buffer:0,byteOffset:length,byteLength:bytes.length,target};
    parts.push(bytes);length+=bytes.length;
    if(length%4){parts.push(Buffer.alloc(4-length%4));length+=4-length%4}
    check(length<=224*1024**2,'Compatibility output exceeds the display budget');
    return doc.accessors.push({...access,bufferView:doc.bufferViews.push(view)-1,byteOffset:0})-1;
  };
  for(const mesh of doc.meshes||[])for(const pr of mesh.primitives){
    const mat=doc.materials?.[pr.material],normal=mat?.normalTexture;
    const att=pr.attributes;
    if(att.TANGENT!=null||!normal)continue;
    check((pr.mode??4)===4&&!pr.targets?.length&&!pr.extensions&&!normal.extensions,'Tangent generation requires triangle lists without morphs, compressed attributes or transformed normal UVs');
    const pos=accessor(doc,bin,att.POSITION),nor=accessor(doc,bin,att.NORMAL),uv=accessor(doc,bin,att['TEXCOORD_'+(normal.texCoord||0)]);
    const count=pos.a.count,indices=pr.indices==null?null:accessor(doc,bin,pr.indices),corners=indices?.a.count||count;
    check(count<=1200000&&corners%3===0&&corners<=1800000&&report.triangles+corners/3<=1500000,'Mesh exceeds processing budget');
    if(indices)check(indices.a.type==='SCALAR'&&[5121,5123,5125].includes(indices.a.componentType),'Unsupported triangle indices');
    const order=new Uint32Array(corners);
    for(let i=0;i<corners;i++){
      const k=indices?bin.readUIntLE(indices.offset(i),indices.width):i;
      check(k<count,'Invalid triangle index');order[i]=k;
    }
    function unpack(src,n){
      check(src.a.type==='VEC'+n&&src.a.componentType===5126&&src.a.count===count,'Choose float positions, normals and UVs');
      const result=new Float32Array(corners*n);
      for(let i=0;i<corners;i++)for(let j=0;j<n;j++){
        const value=bin.readFloatLE(src.offset(order[i])+4*j);
        check(Number.isFinite(value),'Non-finite vertex data');result[n*i+j]=value;
      }
      return result;
    }
    const normals=unpack(nor,3),t=generateTangents(unpack(pos,3),normals,unpack(uv,2));
    check(t.length===corners*4,'Unexpected tangent count');
    const first=new Int32Array(count).fill(-1),extra=[],newIndex=order.slice(),splits=new Map();
    // Merge only identical tangent tuples from the same original vertex. Conflicting
    // per-corner handedness at mirrored UV seams must duplicate every attribute.
    for(let i=0;i<corners;i++){
      const j=i*4,k=order[i];t[j+3]*=-1;
      check(Math.abs(Math.hypot(t[j],t[j+1],t[j+2])-1)<0.0001&&Math.abs(t[j+3])===1,'Invalid tangent basis');
      // Collapsed UV triangles sometimes return the library's default unit X.
      // Project it onto the normal plane. Use a perpendicular axis if parallel.
      const nx=normals[i*3],ny=normals[i*3+1],nz=normals[i*3+2],len=nx*nx+ny*ny+nz*nz;
      check(len>.99&&len<1.01,'Invalid source normal');
      const dot=(t[j]*nx+t[j+1]*ny+t[j+2]*nz)/len;
      if(Math.abs(dot)>1e-5){
        let x=t[j]-nx*dot,y=t[j+1]-ny*dot,z=t[j+2]-nz*dot,s=Math.hypot(x,y,z);
        if(s<1e-6){[x,y,z]=Math.abs(nx)<.8?[0,nz,-ny]:[-nz,0,nx];s=Math.hypot(x,y,z)}
        t[j]=x/s;t[j+1]=y/s;t[j+2]=z/s;report.fallbackCorners++;
      }
      check(Math.abs(t[j]*nx+t[j+1]*ny+t[j+2]*nz)<.0001,'Tangent is not perpendicular to the source normal');
      if(i%3!==0)check(t[j+3]===t[j-1],'Ambiguous handedness on a degenerate triangle');
      const a=first[k];
      if(a===-1){first[k]=i;continue}
      if(t[a*4]===t[j]&&t[a*4+1]===t[j+1]&&t[a*4+2]===t[j+2]&&t[a*4+3]===t[j+3])continue;
      const key=[k,t[j],t[j+1],t[j+2],t[j+3]].join('/');
      if(!splits.has(key)){
        check(extra.length<500000,'Too many tangent discontinuities');
        splits.set(key,count+extra.length);extra.push(i);
      }
      newIndex[i]=splits.get(key);
    }
    const finalCount=count+extra.length;
    if(extra.length){
      for(const [semantic,index] of Object.entries(att)){
        const src=accessor(doc,bin,index);check(src.a.count===count,'Mismatched attribute length');
        const packed=Buffer.alloc(finalCount*src.width);
        for(let k=0;k<finalCount;k++){
          const start=src.offset(k<count?k:order[extra[k-count]]);
          bin.copy(packed,k*src.width,start,start+src.width);
        }
        att[semantic]=append(packed,{...src.a,count:finalCount});
      }
      const ref={...indices.a,count:corners,componentType:5125};delete ref.min;delete ref.max;
      pr.indices=append(Buffer.from(newIndex.buffer),ref,34963);
    }
    const tangent=new Float32Array(finalCount*4);
    for(let k=0;k<finalCount;k++){
      const i=k<count?first[k]:extra[k-count],offset=k*4;
      if(i<0){
        const n=nor.offset(k),nx=bin.readFloatLE(n),ny=bin.readFloatLE(n+4),nz=bin.readFloatLE(n+8);
        const [x,y,z]=Math.abs(nx)<.8?[0,nz,-ny]:[-nz,0,nx],d=Math.hypot(x,y,z);
        check(d>1e-6,'Invalid unused normal');tangent.set([x/d,y/d,z/d,1],offset);continue
      }
      for(let j=0;j<4;j++)tangent[offset+j]=t[4*i+j];
    }
    att.TANGENT=append(Buffer.from(tangent.buffer),{componentType:5126,type:'VEC4',count:finalCount});
    report.meshes++;report.triangles+=corners/3;report.seamVertices+=extra.length;report.vertices+=count;
  }
  check(report.meshes,'No supported normal-mapped surfaces need tangents');
  doc.buffers[0].byteLength=length;
  const raw=Buffer.from(JSON.stringify(doc)),size=Math.ceil(raw.length/4)*4;
  const header=Buffer.alloc(28+size,32);
  [0x46546c67,2,header.length+length,size,0x4e4f534a].forEach((v,i)=>header.writeUInt32LE(v,i*4));
  raw.copy(header,20);header.writeUInt32LE(length,20+size);header.writeUInt32LE(0x004e4942,24+size);
  const out=Buffer.concat([header,...parts]);
  check(documentOf(out).bin.subarray(0,bin.length).equals(bin),'Original binary prefix changed');
  return {out,report:{...report,result:hash(out)}};
}

function processFile(options,signal){
  signal?.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const task=new Worker(__filename,{workerData:{glbTangent:options},resourceLimits:{maxOldGenerationSizeMb:340,maxYoungGenerationSizeMb:28}});
    let done=false;
    function finish(err,r){
      if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      task.terminate().then(()=>err?reject(err):resolve(r),reject);
    }
    const abort=()=>finish(Error('Tangent processing cancelled'));
    const timer=setTimeout(()=>finish(Error('Tangent processing timed out')),100000);
    signal?.addEventListener('abort',abort,{once:true});
    task.once('message',r=>finish(r.error?Error(r.error):null,r));
    task.once('error',finish);task.once('exit',()=>finish(Error('No output from compatibility worker')));
  });
}
function compatible(lib,{id,rev}){
  return lib.schedule('Tangents',lib.asset(id).name,async h=>{
    const d=await lib.checkSeal(id,rev),r=d.revision;
    check(expected(r),'Select a self-contained GLB with a missing tangent warning.');
    const b=d.members.find(m=>m.role==='entry'),src=lib.blobs.path(b.hash);
    check(b.bytes<=limit,'Choose a GLB under 192 MiB');
    await verify(src,b,h);
    const found=lib.one("SELECT id,seq FROM revisions WHERE asset=? AND base=? AND json_extract(recipe,'$.tool')=? ORDER BY seq DESC LIMIT 1",id,rev,version);
    if(found){
      const prior=await lib.checkSeal(id,found.id);for(const m of prior.members)await verify(lib.blobs.path(m.hash),m,h);
      return {id,rev:found.id,seq:found.seq,reused:true,branch:true,message:'Compatibility revision r'+found.seq+' already verified.'};
    }
    const dir=fresh(at(h.dir,'compatibility')),file=at(dir,'model-tangents.glb');
    try{
      enough(dir,Math.min(224*1024**2,b.bytes*5));
      h.stage('Building tangents and checking UV seams');
      const report=await processFile({src,file,expected:b.hash},h.signal);
      const plan=await lib.plan(file,{trusted:true},h),v=plan.info.validation;
      check(!plan.info.invalid&&v&&!v.skipped&&!v.errors&&!v.truncated&&!v.messages.some(x=>x.code===warning)&&v.warnings<r.info.validation.warnings,'Compatibility output did not pass the glTF validator. Source kept unchanged.');
      h.stage('Verifying compatibility revision');
      await verify(file,{bytes:stamp(file).bytes,hash:report.result},h);
      const m=plan.files.find(m=>m.role==='entry');m.hash=report.result;
      report.originalWarnings=r.info.validation.warnings;report.remainingWarnings=v.warnings;
      return await lib.commitPlan(plan,{asset:id,base:rev,label:'GLB · explicit tangents',makeCurrent:false,duplicate:'separate',
        recipe:{generated:true,type:'compatibility',tool:version,report,sourceSeal:r.seal}},h);
    }finally{
      if(fs.existsSync(file))fs.unlinkSync(file);
      if(fs.existsSync(dir)&&!fs.readdirSync(dir).length)fs.rmdirSync(dir);
    }
  });
}
if(!isMainThread&&workerData?.glbTangent){
  try{
    const {src,file,expected}=workerData.glbTangent;
    check(stamp(resolveChecked(src,'file')).bytes<=limit);
    const data=fs.readFileSync(src);check(hash(data)===expected,'Source changed');
    const {out,report}=generate(data);writeNew(file,out);parentPort.postMessage(report);
  }catch(e){parentPort.postMessage({error:String(e.message).slice(0,500)})}
}
module.exports={documentOf,accessor,generate,compatible,expected,version};

