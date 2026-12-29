'use strict';
// A bounded reader for common reference-bearing formats. It never executes imported code.
const {fs,path,check,hash}=require('./files.cjs');
const zlib=require('node:zlib');
const {isMainThread,parentPort,workerData,Worker}=require('node:worker_threads');
const MAX_JSON=32*1024**2;
const validCount=n=>Number.isSafeInteger(n)&&n>=0;
const take=(file,max=MAX_JSON)=>{
  check(fs.statSync(file).size<=max,'File is too large for the built-in inspector');
  return fs.readFileSync(file);
};
function readGLTF(file,format=path.extname(file).slice(1).toLowerCase()) {
  let doc,embedded=-1;
  if(format==='glb'){
    const fd=fs.openSync(file,'r');
    const read=(size,pos)=>{const b=Buffer.allocUnsafe(size);check(fs.readSync(fd,b,0,size,pos)===size,'Truncated GLB');return b};
    try{
      const h=read(20,0),total=fs.fstatSync(fd).size;
      check(h.toString('ascii',0,4)==='glTF' && h.readUInt32LE(4)===2 && h.readUInt32LE(8)===total,'Invalid GLB header or length');
      const len=h.readUInt32LE(12);
      check(len>0&&len<=MAX_JSON&&len%4===0&&20+len<=total&&h.readUInt32LE(16)===0x4e4f534a,'Invalid or oversized GLB JSON');
      doc=JSON.parse(read(len,20).toString('utf8'));
      if(total>20+len){
        const bin=read(8,20+len);
        embedded=bin.readUInt32LE(0);
        check(bin.readUInt32LE(4)===0x004e4942&&len+28+embedded===total&&embedded%4===0,'Invalid GLB binary chunk');
      }
    }finally{fs.closeSync(fd)}
  }else doc=JSON.parse(take(file).toString('utf8').replace(/^\uFEFF/,''));
  check(doc.asset?.version==='2.0','Expected glTF 2.0');
  const {buffers=[],images=[],bufferViews=[],accessors=[],nodes=[],meshes=[],animations=[],skins=[],materials=[],textures=[]}=doc;
  const refs=[],issues=[];
  for(const list of [buffers,images,bufferViews,accessors,nodes,meshes,animations,skins,materials,textures])check(Array.isArray(list)&&list.length<=500000,'Invalid glTF array');
  const validIndex=(list,k)=>{check(validCount(k)&&k<list.length,'Invalid glTF index');return list[k]};
  const ref=(uri,kind,expected)=>{
    check(typeof uri==='string' && uri.length>0,'Invalid glTF URI');
    if(uri.startsWith('data:')){
      const ix=uri.indexOf(',');check(ix>0&&ix<256 && /;base64$/i.test(uri.slice(0,ix)),'Unsupported embedded URI encoding');
      const bytes=Buffer.byteLength(uri.slice(ix+1),'base64');
      if(expected!=null)check(bytes===expected,'Embedded buffer size mismatch');
      refs.push({kind,ref:'data:…',embedded:true});return;
    }
    let relative;try{relative=decodeURIComponent(uri)}catch{throw Error('Malformed percent-encoded URI')}
    refs.push({ref:uri,relative,kind,expected});
  };
  for(const [i,b] of buffers.entries()){
    check(validCount(b.byteLength),'Invalid buffer size');
    if(b.uri!==undefined)ref(b.uri,'buffer',b.byteLength);
    else check(i===0 && embedded>=b.byteLength && embedded-b.byteLength<4,'Missing or truncated binary buffer');
  }
  for(const v of bufferViews){
    const b=validIndex(buffers,v.buffer),offset=v.byteOffset??0;
    check(validCount(offset)&&validCount(v.byteLength)&&offset+v.byteLength<=b.byteLength,'Buffer view exceeds its buffer');
    if(v.byteStride!==undefined)check(validCount(v.byteStride)&&v.byteStride>=4&&v.byteStride<=252&&v.byteStride%4===0,'Invalid byte stride');
  }
  for(const a of accessors){
    const unit=({5120:1,5121:1,5122:2,5123:2,5125:4,5126:4})[a.componentType],dims=({SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16})[a.type];
    check(unit&&dims&&validCount(a.count)&&a.count<200000000,'Invalid glTF accessor');
    if(a.bufferView!==undefined){
      const view=validIndex(bufferViews,a.bufferView),o=a.byteOffset??0,step=view.byteStride||unit*dims;
      check(validCount(o)&&step>=unit*dims&&o+Math.max(0,a.count-1)*step+(a.count?unit*dims:0)<=view.byteLength,'Accessor exceeds its buffer view');
    }
    if(a.sparse){
      check(validCount(a.sparse.count)&&a.sparse.count<=a.count,'Invalid sparse accessor');
      validIndex(bufferViews,a.sparse.indices.bufferView);validIndex(bufferViews,a.sparse.values.bufferView);
    }
  }
  for(const im of images){if(im.uri!==undefined)ref(im.uri,'image');else validIndex(bufferViews,im.bufferView)}
  for(const t of textures)if(t.source!==undefined)validIndex(images,t.source);
  let vertices=0,triangles=0,uvSets=0,morphs=0,weighted=0;
  for(const m of meshes)for(const p of m.primitives){
    const attrs=p.attributes;
    for(const ix of Object.values(attrs))validIndex(accessors,ix);
    if(p.material!==undefined)validIndex(materials,p.material);
    const pos=validIndex(accessors,attrs.POSITION),count=p.indices!==undefined?validIndex(accessors,p.indices).count:pos.count;
    vertices+=pos.count;
    if([undefined,4].includes(p.mode))triangles+=Math.floor(count/3);
    if([5,6].includes(p.mode))triangles+=Math.max(0,count-2);
    uvSets=Math.max(uvSets,Object.keys(attrs).filter(k=>k.startsWith('TEXCOORD_')).length);
    weighted=Math.max(weighted,Object.keys(attrs).filter(k=>k.startsWith('WEIGHTS_')).length*4);
    morphs=Math.max(morphs,p.targets?.length||0);
  }
  const parent=new Map();
  for(const [k,n] of nodes.entries()){
    if(n.mesh!==undefined)validIndex(meshes,n.mesh);
    if(n.skin!==undefined)validIndex(skins,n.skin);
    for(const ch of n.children||[]){validIndex(nodes,ch);check(!parent.has(ch),'Multiple parents in glTF hierarchy');parent.set(ch,k)}
  }
  for(const k of parent.keys()){let i=k,fuel=1024;while(parent.has(i)){check(--fuel>0,'Cyclic or too deep glTF hierarchy');i=parent.get(i)}}
  for(const s of skins){for(const ix of s.joints)validIndex(nodes,ix);if(s.inverseBindMatrices!==undefined)validIndex(accessors,s.inverseBindMatrices)}
  for(const a of animations){
    for(const ch of a.channels){validIndex(a.samplers,ch.sampler);if(ch.target.node!==undefined)validIndex(nodes,ch.target.node)}
    for(const s of a.samplers){validIndex(accessors,s.input);validIndex(accessors,s.output)}
  }
  const allowed=new Set(['KHR_materials_unlit','KHR_materials_emissive_strength','KHR_materials_ior','KHR_materials_specular','KHR_materials_sheen','KHR_materials_transmission','KHR_materials_clearcoat','KHR_texture_transform','KHR_mesh_quantization','KHR_lights_punctual','EXT_mesh_gpu_instancing','EXT_texture_webp']);
  for(const e of new Set([...(doc.extensionsRequired||[]),...(doc.extensionsUsed||[])]))if(!allowed.has(e))issues.push('Unverified extension: '+e);
  if(!nodes.length)issues.push('No nodes in scene');
  return {refs,issues,info:{basis:'glTF source primitives',objects:nodes.filter(n=>n.mesh!==undefined).length,nodes:nodes.length,meshes:meshes.length,vertices,triangles,uvSets,weightChannels:weighted,morphs,parents:parent.size,
    materials:materials.length,materialList:materials.slice(0,1000).map((m,i)=>({name:m.name||'Material '+(i+1),colour:m.pbrMetallicRoughness?.baseColorFactor?.slice(0,4),texture:m.pbrMetallicRoughness?.baseColorTexture?.index,alpha:m.alphaMode||'OPAQUE',doubleSided:!!m.doubleSided})),
    images:images.length,textures:textures.length,bones:new Set(skins.flatMap(s=>s.joints)).size,skins:skins.length,actions:animations.map((a,i)=>a.name||'Clip '+(i+1)),channels:animations.map(a=>a.channels.length),
    extensions:doc.extensionsUsed||[],playable:!refs.some(r=>!r.embedded)&&!issues.length}};
}
function dna(buf) {
  let off=0;
  function tag(t){check(buf.toString('ascii',off,off+t.length)===t,'Unexpected Blender schema');off+=t.length}
  function u32(){const n=buf.readUInt32LE(off);off+=4;check(n<150000,'Oversized Blender schema');return n}
  function u16(){const n=buf.readUInt16LE(off);off+=2;return n}
  function align(){off=Math.ceil(off/4)*4}
  function list(){
    const nums=u32(),a=[];
    for(let i=0;i<nums;i++){const end=buf.indexOf(0,off);check(end>=off&&end-off<=512,'Bad field name');a.push(buf.toString('utf8',off,end));off=end+1}
    align();return a;
  }
  tag('SDNANAME');const names=list();tag('TYPE');const types=list();tag('TLEN');
  const lens=types.map(()=>u16());align();tag('STRC');const count=u32(),structs=[];
  for(let k=0;k<count;k++){
    const ty=u16(),n=u16(),fields=new Map();let pos=0;
    for(let i=0;i<n;i++){
      const t=u16(),field=names[u16()];
      let bytes=/^\(?\*/.test(field)?8:lens[t];
      for(const chunk of field.matchAll(/\[(\d+)\]/g))bytes*=Number(chunk[1]);
      fields.set(field.split('[')[0].replace(/^\*+/,''),{pos,bytes,type:types[t]});pos+=bytes;
    }
    structs.push({type:types[ty],fields,size:lens[ty],ok:pos===lens[ty]});
  }
  return structs;
}
function blend(file,readViewport=false){
  let b=take(file,384*1024**2);
  const cfg={maxOutputLength:512*1024**2};
  if(b[0]===40)b=zlib.zstdDecompressSync(b,cfg);
  if(b[0]===31)b=zlib.gunzipSync(b,cfg);
  check(b.toString('ascii',0,9)==='BLENDER-v','Unknown Blender header. Use original package mode.');
  let schema=null,done=false;
  function blocks(callback){
    let count=0;
    for(let off=12;off+24<=b.length;){
      const code=b.toString('ascii',off,off+4).replace(/\0+$/,''),n=b.readUInt32LE(off+4),ty=b.readUInt32LE(off+16),num=b.readUInt32LE(off+20),next=off+24+n;
      check(next<=b.length && ++count<=3000000,'Truncated or oversized Blender data');
      if(code==='ENDB'){done=true;break}
      callback(code,off+24,n,ty,num,off+8);off=next;
    }
  }
  blocks((code,p,n)=>{if(code==='DNA1'){check(n<=16777216,'Schema too large');schema=dna(b.subarray(p,p+n))}});
  check(done&&schema,'No complete embedded Blender schema');
  const info={basis:'Native Blender data blocks',version:Number(b.toString('ascii',9,12)),objects:0,materials:0,materialList:[],meshes:0,parents:0,vertices:0,modifiers:0,modifierTypes:{},actions:[],images:0,packed:0,collections:0,collectionNames:[],meshNames:[],bones:0,rigs:0,shapeKeys:0,drivers:0,constraints:0,linked:0};
  const refs=[],issues=new Set(),structs=new Map(schema.map(s=>[s.type,s]));
  function field(st,base,label){
    if(!st?.fields.has(label))return Buffer.alloc(0);
    check(st.ok,'Unrecognised field layout for '+st.type);
    const {pos,bytes}=st.fields.get(label);
    check(pos+bytes<=st.size,'Invalid field size');return b.subarray(base+pos,base+pos+bytes);
  }
  const asText=buf=>buf.toString('utf8',0,buf.includes(0)?buf.indexOf(0):buf.length);
  const resources={Image:'name',Library:'name',MovieClip:'name',bSound:'name',CacheFile:'filepath',VFont:'name',Volume:'filepath',MeshCacheModifierData:'filepath',FluidDomainSettings:'cache_directory',PointCache:'path'};
  blocks((code,p,n,ix,num)=>{
    const st=schema[ix];if(!st||!st.size||!num||st.size>n)return;
    const ty=st.type;
    const data=k=>field(st,p,k),str=l=>asText(data(l)),flag=l=>data(l).some(i=>i!==0);
    const u=l=>{const r=data(l);return r.length?r.readUIntLE(0,Math.min(4,r.length)):0};
    const identifier=()=>asText(field(structs.get('ID'),p,'name')).slice(2);
    if(ty==='FileGlobal'){info.subversion=u('subversion');info.minimum=[u('minversion'),u('minsubversion')].join('.')}
    if(ty==='Object'){info.objects++;if(flag('parent'))info.parents++;if(u('type')===1&&info.meshNames.length<2500)info.meshNames.push(identifier())}
    if(ty==='Mesh'){info.meshes++;info.vertices+=u('totvert')}
    if(ty==='Material'){
      info.materials++;
      if(info.materialList.length<1000){
        const mat={name:identifier()};
        // Only the opt-in, read-only palette worker requests these values.
        // Read floats by the embedded DNA schema. Do not infer shader results.
        if(readViewport&&code==='MA'&&st.ok&&num===1&&st.fields.get('id')?.type==='ID'&&st.fields.get('id').pos===0){
          const channels=['r','g','b','a'];
          if(channels.every(k=>st.fields.get(k)?.type==='float'&&st.fields.get(k).bytes===4)){
            const rgba=channels.map(k=>data(k).readFloatLE(0));
            if(rgba.every(v=>Number.isFinite(v)&&v>=0&&v<=1))mat.viewport=rgba;
          }
        }
        info.materialList.push(mat);
      }
    }
    if(ty==='Collection'){info.collections++;if(info.collectionNames.length<2000)info.collectionNames.push(identifier())}
    if(ty==='bAction')info.actions.push(identifier());
    if(ty==='Image')info.images++;
    if(ty==='Library')info.linked++;
    if(ty==='bArmature')info.rigs++;
    if(ty==='Bone')info.bones++;
    if(ty==='KeyBlock')info.shapeKeys++;
    if(ty==='ChannelDriver')info.drivers++;
    if(ty==='bConstraint')info.constraints++;
    if(ty.endsWith('ModifierData')){info.modifiers++;info.modifierTypes[ty]=(info.modifierTypes[ty]||0)+1}
    if(ty==='NodesModifierBake'||ty==='PointCache'&&flag('cache_disk'))issues.add('Simulation or node cache requires inspection');
    if(!Object.hasOwn(resources,ty))return;
    const ref=str(resources[ty]);
    if(ty==='VFont'&&ref==='<builtin>')return;
    if(ty==='Image'&&[4,5].includes(u('source')))return;
    if(flag('packedfile')||flag('packedfiles')||flag('newpackedfile')){
      info.packed++;refs.push({ref:ref||identifier()||ty,kind:ty,embedded:true});
      if(ty==='Image'&&[2,6].includes(u('source')))issues.add('Check every packed sequence or tile');
      return;
    }
    if(!ref){if(!['Image','PointCache','FluidDomainSettings'].includes(ty))issues.add(ty+' has no readable path');return}
    check(refs.length<20000,'Too many Blender resources');
    refs.push({ref,relative:ref.replace(/^\/\//,''),kind:ty,sequence:ty==='Image'&&u('source')===2,folder:ty==='FluidDomainSettings'||ty==='PointCache'});
  });
  if(info.drivers)issues.add('Drivers require a trusted environment. Scripts are disabled.');
  if(info.linked)issues.add('Linked libraries require native readback');
  if(info.version>405||info.version===405&&info.subversion>92)issues.add('Newer Blender writer. Automatic resave is blocked.');
  info.writer=info.version+'.'+(info.subversion??'?');
  info.newer=info.version>405||info.version===405&&info.subversion>92;
  return {refs,info,issues:[...issues]};
}

function objText(file,mtl){
  const input=take(file,64*1024**2).toString('utf8'),refs=[],issues=new Set(),names=[];
  let vertices=0,triangles=0,uv=0;
  function split(line){
    const parts=line.match(/(?:[^\s"\\]|\\.|"[^"]*"|\\)+/g)||[];
    return parts.map(s=>s.replace(/^"(.*)"$/,'$1').replace(/\\([ #"])/g,'$1'));
  }
  if(input.includes('\ufffd'))issues.add('Check text encoding before resolving names');
  for(const line of input.replace(/\\\r?\n/g,' ').split(/\r?\n/)){
    const s=line.replace(/\s+#.*$/,'').trim();if(!s||s.startsWith('#'))continue;
    const k=s.split(/\s/,1)[0].toLowerCase(),v=s.slice(k.length).trim();
    if(!mtl) {
      if(k==='v')vertices++;else if(k==='vt')uv++;else if(k==='f')triangles+=Math.max(0,v.split(/\s+/).length-2);
      else if(k==='mtllib'){
        const candidates=split(v);check(candidates.length<=500,'Too many library names');
        refs.push({kind:'MTL',ref:v,relative:candidates.join(' '),candidates});
      }else if(k==='call'||k==='csh'||k==='maplib')issues.add('Unsupported OBJ directive: '+k);
    }else if(k==='newmtl')names.push({name:v});
    else if(/^(?:map_.+|bump|disp|decal|refl|norm)$/.test(k)){
      const vals=split(v);
      while(vals[0]?.startsWith('-')){
        const flag=vals.shift().toLowerCase();
        if(['-o','-s','-t'].includes(flag)){
          let i=0;while(i++<3&&vals.length>1&&Number.isFinite(+vals[0]))vals.shift();
        }else if(flag==='-mm')vals.splice(0,2);
        else if(['-bm','-type','-clamp','-imfchan','-boost','-texres','-cc','-blendu','-blendv','-colorspace','-chan'].includes(flag))vals.shift();
        else {issues.add('Unrecognised material option: '+flag);break}
      }
      refs.push({kind:k,ref:v,relative:vals.join(' ')});
    }
    check(refs.length<20000,'Too many references');
  }
  if(!mtl&&(!vertices||!triangles))issues.add('No polygon mesh found');
  return {info:mtl?{materialList:names}:{vertices,triangles,uvSets:uv?1:0,basis:'OBJ polygon counts'},refs,issues:[...issues]};
}
function fbx(file){
  const b=take(file,256*1024**2);
  check(b.toString('binary',0,20)==='Kaydara FBX Binary  ','ASCII or unknown FBX. Supply its media folder.');
  const version=b.readUInt32LE(23),wide=version>=7500,width=wide?8:4,head=3*width+1;
  const num=i=>wide?Number(b.readBigUInt64LE(i)):b.readUInt32LE(i);
  const refs=[],issues=['FBX requires target material and importer checks'];
  const info={version,basis:'FBX records',objects:0,meshes:0,materials:0,images:0,packed:0};
  let budget=2000000;
  function walk(i,end,depth=0,video=null){
    check(depth<256,'FBX nesting limit');
    while(i+head<=end){
      check(--budget>0,'Too many FBX records');
      const next=num(i);if(!next)return;
      const len=num(i+width*2),nameEnd=i+head+b[i+head-1],name=b.toString('utf8',i+head,nameEnd);
      check(next<=end&&next>i&&nameEnd+len<=next,'Invalid FBX record');
      if(name==='Model')info.objects++;if(name==='Geometry')info.meshes++;if(name==='Material')info.materials++;
      let media=video;
      if(name==='Video'){info.images++;media={}}
      if(media&&['RelativeFilename','Filename','FileName','Content'].includes(name)&&len>=5){
        const bytes=b.readUInt32LE(nameEnd+1);check(bytes<=len-5,'Bad media property');
        if(name==='Content'){media.packed=bytes>0}
        else if(bytes<32768 && b[nameEnd]===83)media[name]=b.toString('utf8',nameEnd+5,nameEnd+5+bytes).replace(/\0+$/,'');
      }
      if(nameEnd+len<next)walk(nameEnd+len,next,depth+1,media);
      if(name==='Video'){
        const ref=media.RelativeFilename||media.FileName||media.Filename||'';
        if(media.packed)info.packed++;
        refs.push({kind:'FBX media',ref,relative:ref,embedded:!!media.packed});
      }
      i=next;
    }
  }
  walk(27,b.length);
  return {info,refs,issues};
}
function inspect(file,storageFormat) {
  const ext=storageFormat||path.extname(file).slice(1).toLowerCase();
  try{
    if(['glb','gltf'].includes(ext))return readGLTF(file,ext);
    if(ext==='blend')return blend(file);
    if(ext==='obj'||ext==='mtl')return objText(file,ext==='mtl');
    if(ext==='fbx')return fbx(file);
    if(ext==='usda'||ext==='usd'){
      const s=take(file).toString('utf8');check(s.startsWith('#usda'),'Binary USD requires a native resolver');
      return {refs:[...s.matchAll(/@([^@\n]{1,4096})@/g)].slice(0,20000).map(a=>({ref:a[1],kind:'USD layer or asset'})),info:{},issues:['Review USD payloads, variants and resolver context in the host']};
    }
    if(['jpg','jpeg','png','webp','bmp','tif','tiff','exr','hdr','gif','txt','stl','ply','bvh'].includes(ext))return {info:{},refs:[],issues:[]};
    return {info:{},refs:[],issues:['Stored as supplied. Dependencies are unverified for this format.']};
  }catch(e){return {info:{invalid:true},issues:['Could not inspect: '+String(e.message).slice(0,350)],refs:[]}}
}
function inspectAsync(file,hooks={},storageFormat){
  if(storageFormat)check(['glb','gltf'].includes(storageFormat),'Invalid stored preview type');
  if(!storageFormat&&!/\.(glb|gltf|blend|obj|mtl|fbx|usda?)$/i.test(file))return Promise.resolve(inspect(file));
  return inspectWorker({file,storageFormat},hooks);
}
function inspectMember(file,storageFormat,hooks={}){
  check(['glb','gltf','blend','obj','mtl','fbx','usda','usd'].includes(storageFormat),'No dependency reader for this member');
  return inspectWorker({file,storageFormat},hooks);
}
function viewportAsync(file,hooks={}){
  return inspectWorker({file,viewport:true},hooks);
}
function inspectWorker(payload,hooks){
  return new Promise((resolve,reject)=>{
    hooks.signal?.throwIfAborted();
    const worker=new Worker(__filename,{workerData:payload,resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:32}});
    const abort=()=>{worker.terminate();finish(null,Error('Inspection cancelled'))};
    const timeout=setTimeout(()=>{worker.terminate();finish(null,Error('Inspector exceeded the time limit'))},45000);
    function finish(value,e){
      clearTimeout(timeout);hooks.signal?.removeEventListener('abort',abort);
      if(e)reject(e);else resolve(value);
    }
    hooks.signal?.addEventListener('abort',abort,{once:true});
    worker.once('message',v=>finish(v));worker.once('error',e=>finish(null,e));
    worker.once('exit',n=>{if(n)finish(null,Error('Inspector ended early'))});
  });
}
if(!isMainThread&&workerData?.file){
  if(workerData.viewport){
    const {info}=blend(workerData.file,true);
    parentPort.postMessage(info.newer||info.linked||info.materials!==info.materialList.length?[]:info.materialList);
  }else parentPort.postMessage(inspect(workerData.file,workerData.storageFormat));
}
module.exports={inspect,inspectAsync,readGLTF,blend,viewportAsync,inspectMember};

