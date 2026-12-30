'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {cleanJpeg}=require('./jpeg-safe.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const [source,manifestFile,output]=process.argv.slice(2);
if(!source||!manifestFile||!output)throw Error('Usage: node bake-preview-glb.cjs original.glb manifest.json output.glb');
assert.notEqual(path.resolve(source),path.resolve(output),'Never overwrite original preview');
const raw=fs.readFileSync(source),jsonSize=raw.readUInt32LE(12),binHead=20+jsonSize;
assert.equal(raw.readUInt32LE(0),0x46546c67);assert.equal(raw.readUInt32LE(4),2);
assert.equal(raw.readUInt32LE(16),0x4e4f534a);assert.equal(raw.readUInt32LE(binHead+4),0x004e4942);
const j=JSON.parse(raw.subarray(20,binHead).toString()),before=structuredClone(j);
const original=raw.subarray(binHead+8,binHead+8+raw.readUInt32LE(binHead));
assert.equal(j.buffers.length,1);assert(!j.images?.length&&!j.textures?.length,'Requires original untextured GLB');
const manifest=JSON.parse(fs.readFileSync(manifestFile,'utf8')),byName=new Map(manifest.map(m=>[m.name,m]));
assert.equal(byName.size,j.materials.length);assert.equal(manifest.length,byName.size);
j.images=[];j.textures=[];j.samplers=[{magFilter:9729,minFilter:9987,wrapS:33071,wrapT:33071}];
j.extensionsUsed=[...new Set([...(j.extensionsUsed||[]),'KHR_texture_transform'])];
j.extensionsRequired=[...new Set([...(j.extensionsRequired||[]),'KHR_texture_transform'])];
j.asset.extras={...(j.asset.extras||{}),assetLibraryPreview:{kind:'baked-uv-base-colour',sourcePreviewSHA256:sha(raw),note:'Baked source UV base-colour; not a native shader or original.'}};
let length=j.buffers[0].byteLength;
const parts=[original.subarray(0,length)],audit={source:sha(raw),maps:[],primitives:0,uvSamples:0};
function append(data){const padding=(4-length%4)%4;if(padding){parts.push(Buffer.alloc(padding));length+=padding}
  const offset=length;parts.push(data);length+=data.length;return offset;
}
const mapping=[];
for(const [i,m] of j.materials.entries()){
  const record=byName.get(m.name);assert(record&&record.sampleColours>=8,'Missing or flat source texture '+m.name);
  assert(/^\d{2}\.jpg$/.test(record.file),'Unsafe map name');
  const raster=fs.readFileSync(path.join(path.dirname(manifestFile),record.file));
  assert.equal(raster.length,record.bytes);
  const {data:img,removed}=cleanJpeg(raster);
  const offset=append(img);const b=j.bufferViews.push({buffer:0,byteOffset:offset,byteLength:img.length})-1;
  j.images.push({name:m.name+' baked base colour',mimeType:'image/jpeg',bufferView:b});
  j.textures.push({sampler:0,source:i});
  const [lu,lv]=record.low,[hu,hv]=record.high;const scale=[1/(hu-lu),1/(hv-lv)],shift=[-lu*scale[0],(hv-1)*scale[1]];
  assert(scale.every(x=>Number.isFinite(x)&&x>0));
  mapping.push({scale,shift,lo:[1,1],hi:[0,0]});
  const p=m.pbrMetallicRoughness??={};
  const old=p.baseColorFactor||[1,1,1,1];p.baseColorFactor=[1,1,1,old[3]];
  p.baseColorTexture={index:i,texCoord:0,extensions:{KHR_texture_transform:{offset:shift,scale}}};
  audit.maps.push({name:m.name,sha256:sha(img),bytes:img.length,colourSamples:record.sampleColours,removedMetadataSegments:removed,scale,offset:shift});
}
for(const primitive of j.meshes.flatMap(m=>m.primitives)){
  if(!Number.isInteger(primitive.material))continue;
  const accessor=j.accessors[primitive.attributes.TEXCOORD_0];assert(accessor&&accessor.type==='VEC2'&&accessor.componentType===5126&&!accessor.sparse&&!accessor.normalized,'Expected float UV0');
  const v=j.bufferViews[accessor.bufferView],loc=(v.byteOffset||0)+(accessor.byteOffset||0),stride=v.byteStride||8;
  const {scale,shift,lo,hi}=mapping[primitive.material];audit.primitives++;
  for(let index=0;index<accessor.count;index++){
    const u=original.readFloatLE(loc+index*stride),vv=original.readFloatLE(loc+index*stride+4);
    const p=[u*scale[0]+shift[0],vv*scale[1]+shift[1]];
    for(let c=0;c<2;c++){assert(p[c]>=-1e-4&&p[c]<=1.0001,'UV outside baked region: '+p[c]);lo[c]=Math.min(lo[c],p[c]);hi[c]=Math.max(hi[c],p[c])}
    audit.uvSamples++;
  }
}
for(let i=0;i<audit.maps.length;i++)Object.assign(audit.maps[i],{min:mapping[i].lo,max:mapping[i].hi});
j.buffers[0].byteLength=length;
const padded=Buffer.concat([...parts,Buffer.alloc((4-length%4)%4)]);
assert.deepEqual(j.meshes,before.meshes);assert.deepEqual(j.nodes,before.nodes);assert.deepEqual(j.accessors,before.accessors);assert.deepEqual(j.bufferViews.slice(0,before.bufferViews.length),before.bufferViews);
const visibility=JSON.parse(fs.readFileSync(path.join(path.dirname(manifestFile),'visibility.json'),'utf8'));
const hidden=new Set(visibility.hiddenRenderMeshes.map(n=>{
  assert(n.hideRender===true&&n.displayType==='WIRE'&&n.name.startsWith('COL_')&&n.collections.some(c=>c.includes('Collision guides')));
  return n.name;
}));
assert.equal(hidden.size,66);
const omitted=new Set(),visible=new Set();
for(const n of j.nodes){
  if(!Number.isInteger(n.mesh))continue;
  if(hidden.has(n.name)){
    assert(j.meshes[n.mesh].primitives.every(p=>p.material===undefined),'Collision guide is not a material-free helper');
    omitted.add(n.mesh);delete n.mesh;hidden.delete(n.name);
  }else visible.add(n.mesh);
}
assert.equal(hidden.size,0);assert.equal(omitted.size,66);assert([...omitted].every(m=>!visible.has(m)));
const remap=new Map();j.meshes=j.meshes.filter((m,i)=>{if(omitted.has(i))return false;remap.set(i,remap.size);return true});
for(const n of j.nodes)if(Number.isInteger(n.mesh)){const old=n.mesh;n.mesh=remap.get(old);assert.deepEqual(j.meshes[n.mesh],before.meshes[old])}
j.asset.extras.assetLibraryPreview.excludedRenderHiddenMeshes=visibility.hiddenRenderMeshes.map(n=>n.name);
j.asset.extras.assetLibraryPreview.visibilitySourceSHA256=visibility.sourceHash;
audit.excludedRenderHiddenMeshes=j.asset.extras.assetLibraryPreview.excludedRenderHiddenMeshes;

assert(padded.subarray(0,before.buffers[0].byteLength).equals(original.subarray(0,before.buffers[0].byteLength)));
const json=Buffer.from(JSON.stringify(j)),jsonPadded=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,0x20)]);
const header=Buffer.alloc(20);header.writeUInt32LE(0x46546c67,0);header.writeUInt32LE(2,4);header.writeUInt32LE(20+jsonPadded.length+8+padded.length,8);header.writeUInt32LE(jsonPadded.length,12);header.writeUInt32LE(0x4e4f534a,16);
const binHeader=Buffer.alloc(8);binHeader.writeUInt32LE(padded.length,0);binHeader.writeUInt32LE(0x004e4942,4);
const result=Buffer.concat([header,jsonPadded,binHeader,padded]);
assert(result.length<20_000_000,'Preview exceeds share verification cap');
fs.writeFileSync(output,result,{flag:'wx'});
audit.result=sha(result);audit.bytes=result.length;
fs.writeFileSync(output+'.json',JSON.stringify(audit,null,2),{flag:'wx'});
console.log(JSON.stringify({maps:audit.maps.length,primitives:audit.primitives,uvSamples:audit.uvSamples,bytes:audit.bytes,sha:audit.result}));