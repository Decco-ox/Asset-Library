'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const src=path.resolve(__dirname,'../src');
const load=name=>import(pathToFileURL(path.join(src,name)));
test('Shared preview resources are disposed once, including shared bitmap data',async()=>{
  const T=await load('three/build/three.module.min.js'),{releaseScene}=await load('preview-scene.js');
  const geometry=new T.BoxGeometry(1,1,1),data={close(){counts.image++}},a=new T.Texture(data),b=new T.Texture(data);
  const m1=new T.MeshStandardMaterial({map:a}),m2=new T.MeshStandardMaterial({map:b});
  const counts={geometry:0,texture:0,material:0,image:0};
  geometry.addEventListener('dispose',()=>counts.geometry++);
  for(const t of [a,b])t.addEventListener('dispose',()=>counts.texture++);
  for(const m of [m1,m2])m.addEventListener('dispose',()=>counts.material++);
  const source=new T.Group(),parent=new T.Group();
  source.add(new T.Mesh(geometry,m1),new T.Mesh(geometry,[m1,m2]));parent.add(source);
  releaseScene(source);
  assert.deepEqual(counts,{geometry:1,texture:2,material:2,image:1});
  assert.equal(source.parent,null);
});
test('Viewport and thumbnail normalization preserve geometry and texture identity',async()=>{
  const T=await load('three/build/three.module.min.js'),{prepareScene,fitDistance}=await load('preview-scene.js');
  const source=new T.Group(),geometry=new T.BoxGeometry(4,2,3),map=new T.Texture(),mat=new T.MeshStandardMaterial({map});
  const mesh=new T.Mesh(geometry,mat); mesh.position.set(15,-9,7);source.add(mesh);
  let v=prepareScene(source),size=v.box.getSize(new T.Vector3()),center=v.box.getCenter(new T.Vector3());
  assert(Math.abs(Math.max(size.x,size.y,size.z)-2.7)<1e-8);
  assert(center.length()<1e-8);assert.equal(mesh.geometry,geometry);assert.equal(mesh.material.map,map);
  const camera=new T.PerspectiveCamera(31,1.15,.005,150);camera.position.set(.78,.46,1.23).normalize().multiplyScalar(6);camera.lookAt(0,0,0);
  let d=fitDistance(v.box,camera);assert(Number.isFinite(d)&&d>0);
  v.object.remove(source);
  v=prepareScene(source,'card');assert(v.box.getCenter(new T.Vector3()).length()<1e-8);
  assert(Math.abs(v.box.getBoundingSphere(new T.Sphere()).radius-1)<1e-8);
  assert.equal(mesh.material.map,map);
});
test('Wireframe/normals/solid round trip restores exact material and texture objects',async()=>{
  const T=await load('three/build/three.module.min.js'),{setSceneShading}=await load('preview-scene.js');
  const source=new T.Group(),map=new T.Texture(),one=new T.MeshStandardMaterial({map}),two=new T.MeshStandardMaterial();
  const group=[one,two],mesh=new T.Mesh(new T.BoxGeometry(),group);source.add(mesh);
  const resource={source,originals:new Map(),override:null,shading:'solid'};
  setSceneShading(resource,'wire');assert.equal(mesh.material.wireframe,true);
  setSceneShading(resource,'normals');assert.equal(mesh.material.isMeshNormalMaterial,true);
  setSceneShading(resource,'solid');assert.equal(mesh.material,group);
  assert.equal(mesh.material[0].map,map);assert.equal(resource.originals.size,0);
});
test('Preview material note distinguishes no maps, baked colour and native material claims',async()=>{
  const {previewMaterialDetails}=await load('preview-scene.js');
  assert.match(previewMaterialDetails({parser:{json:{}}},'blend').description,/no image texture maps/);
  const d=previewMaterialDetails({parser:{json:{textures:[{},{}],asset:{extras:{assetLibraryPreview:{kind:'baked-uv-base-colour'}}}}}},'blend');
  assert.equal(d.count,2);assert.equal(d.baked,true);assert.match(d.description,/bump/);
  assert.equal(previewMaterialDetails({parser:{json:{textures:[{}]}}},'glb').count,1);
});

test('Custom display output takes precedence over old sealed and regenerated previews',async()=>{
  const {selectPreview,previewIdentity}=await load('preview-scene.js');
  const old={role:'preview',hash:'old'},fresh={role:'preview',hash:'fresh',id:'p'},display={role:'display',hash:'baked',id:'b'};
  const initial={members:[old],outputs:[]},updated={members:[old],outputs:[fresh,display]};
  assert.equal(selectPreview(initial),old);
  assert.equal(selectPreview({members:[old],outputs:[fresh]}),fresh);
  assert.equal(selectPreview(updated),display);
  assert.notEqual(previewIdentity(initial),previewIdentity(updated));
});

test('LOD choices share backend and renderer precedence and reject stale outputs',async()=>{
  const {currentFull,currentLevel}=require('../src/core/preview-levels.cjs');
  const {relevantLevels}=await load('preview-scene.js');
  const entry={role:'entry',hash:'native'},old={role:'preview',hash:'old'},display={role:'display',hash:'full'};
  const basic={role:'lod-basic',hash:'small',report:{fullHash:'full',sourceSeal:'seal'}};
  const stale={role:'lod-standard',hash:'stale',report:{fullHash:'old',sourceSeal:'seal'}};
  const detail={revision:{ext:'blend',info:{},seal:'seal'},members:[entry,old],outputs:[basic,stale,display]};
  assert.equal(currentFull(detail),display);assert.equal(currentLevel(detail,'lod-basic'),basic);
  assert.equal(currentLevel(detail,'lod-standard'),null);assert.deepEqual(relevantLevels(detail),{basic});
  assert.deepEqual(relevantLevels(detail,true),{});
  detail.revision={ext:'glb',info:{playable:true}};assert.equal(currentFull(detail),entry);assert.deepEqual(relevantLevels(detail),{});
  detail.revision={ext:'gltf',info:{playable:true}};assert.equal(currentFull(detail),null);
});

test('Auto selects only current verified detail levels using measured full complexity',async()=>{
  const {autoPreviewLevel}=await load('preview-scene.js');
  const entry={role:'entry',hash:'source'};
  const detail={revision:{ext:'glb',info:{playable:true},seal:'seal'},members:[entry],outputs:[]};
  assert.equal(autoPreviewLevel(detail),'full');
  const level=(name,triangles,bytes,fullHash='source')=>({role:'lod-'+name,report:{fullTriangles:triangles,fullBytes:bytes,fullHash,sourceSeal:'seal'}});
  detail.outputs=[level('basic',189300,18506324),level('standard',189300,18506324)];
  assert.equal(autoPreviewLevel(detail),'standard');
  detail.outputs=[level('basic',300000,18506324),level('standard',300000,18506324)];
  assert.equal(autoPreviewLevel(detail),'basic');
  detail.outputs=[level('basic',12000,3000000),level('standard',12000,3000000)];
  assert.equal(autoPreviewLevel(detail),'full');
  detail.outputs=[level('basic',300000,18506324,'old'),level('standard',300000,18506324,'old')];
  assert.equal(autoPreviewLevel(detail),'full');
  assert.equal(autoPreviewLevel(detail,true),'full');
});

test('Detail generation requires successful input validation and refuses new warnings',()=>{
  const {checkStaticInput,checkOutputValidation,currentLevel}=require('../src/core/preview-levels.cjs');
  const info={playable:true,triangles:1000,vertices:1500,nodes:10,images:1,skins:0,morphs:0,actions:[]};
  const validated={errors:0,warnings:0,messages:[]};
  checkStaticInput(info,validated);
  assert.throws(()=>checkStaticInput(info,{skipped:'timed out'}),/validation/);
  assert.throws(()=>checkStaticInput(info,{errors:1}),/validation/);
  assert.throws(()=>checkStaticInput({...info,skins:1},validated),/animated/);
  assert.throws(()=>checkStaticInput({...info,vertices:3000001},validated),/resource budget/);
  checkOutputValidation(validated,validated);
  const existing={errors:0,warnings:1,messages:[{level:1,code:'TANGENT'}]};
  checkOutputValidation(existing,existing);
  checkOutputValidation(existing,validated);
  assert.throws(()=>checkOutputValidation(validated,existing),/warnings/);
  assert.throws(()=>checkOutputValidation(existing,{...existing,messages:[{level:1,code:'OTHER'}]}),/warnings/);
  assert.throws(()=>checkOutputValidation(existing,{skipped:'timeout'}),/validation/);
  const detail={revision:{ext:'glb',info:{playable:true},seal:'new'},members:[{role:'entry',hash:'full'}],
    outputs:[{role:'lod-basic',hash:'basic',report:{fullHash:'full',sourceSeal:'old'}}]};
  assert.equal(currentLevel(detail,'lod-basic'),null);
});