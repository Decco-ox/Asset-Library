'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const {Library}=require('../src/core/library.cjs');
const {backup,restore}=require('../src/core/maintenance.cjs');
const {logical,unique,at,resolveChecked,digest}=require('../src/core/files.cjs');
const {discover}=require('../src/core/resolver.cjs');
const {inspect}=require('../src/core/inspect.cjs');
const {sign,readSigned,makeHandoff,reviewReceipts}=require('../src/core/transfer.cjs');
const {randomUUID:uuid}=crypto;
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function unit(t,opts={}){
  fs.mkdirSync(p.resolve('workbench'),{recursive:true});
  const home=fs.mkdtempSync(p.resolve('workbench','qa-')),root=p.join(home,'store');
  Library.init(root);
  const state={home,root,store:new Library(root,opts),put:(n,data)=>{
    const out=p.join(home,n);fs.mkdirSync(p.dirname(out),{recursive:true});
    fs.writeFileSync(out,Buffer.isBuffer(data)||typeof data==='string'?data:JSON.stringify(data));return out
  }};
  state.reopen=()=>{state.store.close();state.store=new Library(root,opts);return state.store};
  t.after(()=>state.store.close());
  return state;
}
function edit(l,k,op,value){return l.edit({id:k,generation:l.asset(k).generation,action:op,value})}
test('Native byte recovery handles nested empty files, mixed Unicode and duplicate data with separate records',async t=>{
  const f=unit(t);
  const source=f.put('项目/heart asset.xyz',crypto.randomBytes(10000));
  f.put('项目/images/Cœur #1.png',crypto.randomBytes(645));f.put('项目/空.bin','');
  f.put('项目/a/b/'+('long'.repeat(34))+'/mat & paint.json',{v:1});
  const files=fs.readdirSync(p.dirname(source),{recursive:true,withFileTypes:true}).filter(d=>d.isFile()).map(d=>p.relative(p.dirname(source),p.join(d.parentPath,d.name)));
  assert.equal(files.length,4);
  const before=files.map(d=>hash(p.join(p.dirname(source),d)));
  const entry=await f.store.ingest(source,{whole:true});
  const l=f.reopen();assert.equal(l.members(entry.rev).length,4);
  const count=l.overview().counts.stored;
  assert.equal((await l.ingest(source,{whole:true})).duplicates[0].id,entry.id);
  const other=await l.ingest(source,{whole:true,duplicate:'separate'});assert.notEqual(entry.id,other.id);
  assert.equal(count,l.overview().counts.stored);
  const out=await l.exportPackage(entry.id,entry.rev,f.home,{folder:'output'});
  assert.deepEqual(files.map(d=>hash(p.join(out.dir,'Files',d))),before);
  assert.deepEqual(files.map(d=>hash(p.join(p.dirname(source),d))),before);
  await assert.rejects(l.exportPackage(entry.id,entry.rev,f.home,{folder:'output'}),/already exists/);
  await assert.rejects(l.exportPackage(entry.id,entry.rev,f.root),/outside/);
  await assert.rejects(l.ingest(l.blobs.path(l.members(entry.rev)[0].hash)),/application files/);
  assert.deepEqual(files.map(d=>hash(p.join(out.dir,'Files',d))),before);
});
test('Path restrictions reject traversal, alternate streams, collisions, drive paths and a directory junction',async t=>{
  const f=unit(t);
  for(const n of ['../x','d:/data','\\\\server\\photo','a..\\f','a//file','Lpt1.txt','x:stream','Dir/aux','a/..','NUL.','foo/COM2.dat','C:\\temp\\v','folder/item '])assert.throws(()=>logical(n),/unsafe|invalid/i);
  for(const list of [['a','A'],['café.png','cafe\u0301.png'],['here','here/file']])assert.throws(()=>unique(list));
  const outside=f.put('target/proof.bin','proof');
  const trap=p.join(f.home,'link');
  if(process.platform==='win32')fs.symlinkSync(p.dirname(outside),trap,'junction');else fs.symlinkSync(p.dirname(outside),trap,'dir');
  assert.throws(()=>resolveChecked(p.join(trap,'proof.bin')),/Links|Resolved/);
  await assert.rejects(f.store.ingest(p.join(trap,'proof.bin')),/Links|Resolved/);
  assert.equal(fs.readFileSync(outside,'utf8'),'proof');
});
test('Valid glTF with percent-encoded parent URI is checked inside the explicit project only',async t=>{
  const f=unit(t);
  const values=new Float32Array([0,0,0,1,0,0,0,1,0]);
  const buffer=f.put('project/shared/a b.bin',Buffer.from(values.buffer));
  const gltf={asset:{version:'2.0'},scenes:[{nodes:[0]}],scene:0,nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    buffers:[{uri:'../shared/a%20b.bin',byteLength:36}],bufferViews:[{buffer:0,byteLength:36,target:34962}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}]};
  const file=f.put('project/models/scene.gltf',gltf);
  const alone=await discover(file);assert.equal(alone.state,'incomplete');assert.equal(alone.edges[0].state,'blocked');
  await assert.rejects(f.store.ingest(file),/missing/);
  const root=p.join(f.home,'project'),included=await discover(file,{root});
  assert.equal(included.files.length,2);assert.equal(included.state,'complete');assert.equal(included.info.validation.errors,0);
  const packet=await f.store.ingest(file,{root}),out=await f.store.exportPackage(packet.id,packet.rev,f.home);
  assert.equal(hash(p.resolve(p.dirname(out.file),'../shared/a b.bin')),hash(buffer));
  const review=await f.store.previewPlan(file,{root});f.put('project/shared/a b.bin',Buffer.alloc(36));
  await assert.rejects(f.store.ingest(file,{plan:review.plan,expected:review.fingerprint}),/changed/);
  const remote=f.put('project/models/bad.gltf',{...gltf,buffers:[{byteLength:36,uri:'https://example.invalid/asset.bin'}]});
  const blocked=await discover(remote,{root});assert.equal(blocked.state,'incomplete');assert.equal(blocked.edges[0].state,'blocked');
  const partial=await f.store.ingest(remote,{root,acceptIncomplete:true});
  await assert.rejects(f.store.exportPackage(partial.id,partial.rev,f.home),/incomplete/);
  const exact=await f.store.exportPackage(partial.id,partial.rev,f.home,{acceptIncomplete:true});assert.equal(hash(remote),hash(exact.file));
});
test('OBJ dependencies include multiple MTLs, image options, spaces, tile sets and unresolved layers',async t=>{
  const f=unit(t);
  const obj=f.put('obj/mesh.obj','mtllib stone.mtl paint.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n');
  f.put('obj/stone.mtl','newmtl rough\nmap_Kd -s 2 2 1 -o 0 0 0 "Paint sample.png"\n');
  f.put('obj/paint.mtl','newmtl test\nmap_bump -bm 0.6 tile.<UDIM>.exr\n');
  f.put('obj/Paint sample.png','a');f.put('obj/tile.1001.exr','t1');f.put('obj/tile.1002.exr','t2');
  const plan=await discover(obj);
  assert.equal(plan.files.length,6);assert.equal(plan.edges.length,5);assert.equal(plan.state,'unknown');assert.equal(plan.info.materialList.length,2);
  fs.renameSync(p.join(f.home,'obj/Paint sample.png'),p.join(f.home,'obj/removed.png'));
  const missing=await discover(obj);assert.equal(missing.state,'incomplete');assert(missing.edges.find(e=>e.state==='missing'));
  const scene=f.put('usd/scene.usda','#usda 1.0\n(subLayers = [@included.usda@, @missing.usda@])');
  f.put('usd/included.usda','#usda 1.0\n');
  const layers=await discover(scene);assert.equal(layers.files.length,2);assert.equal(layers.state,'incomplete');
});
test('Corrupt GLB, invalid glTF graphs cannot pass as valid originals for conversion',async t=>{
  const f=unit(t);
  const bad=f.put('bad.glb','garbage data');
  assert(inspect(bad).info.invalid);
  const cyc=f.put('cyc.gltf',{asset:{version:'2.0'},nodes:[{children:[1]},{children:[0]}]});
  assert(inspect(cyc).info.invalid);
  const v=await f.store.ingest(bad);
  assert.equal(v.state,'unknown');assert.equal(hash((await f.store.exportPackage(v.id,v.rev,f.home)).file),hash(bad));
  await assert.rejects(makeHandoff(f.store,{id:v.id,rev:v.rev,target:'blender',operation:'import'}),/invalid/i);
});
test('Two revisions stay intact through a failed batch, archive, restart, duplicate detection, and restore',async t=>{
  let fail=false;const f=unit(t,{fault:(phase,op)=>{if(fail&&phase==='beforeCommit'&&op==='archive')throw Error('Simulated full disk')}});
  const l=f.store,src=f.put('cat/file.bin','A');
  const a=await l.ingest(src,{folder:'c0'});const b=await l.ingest(f.put('next.txt','B'));
  await l.ingest(f.put('cat/file.bin','new revision'),{asset:a.id,base:a.rev});
  edit(l,a.id,'metadata',{notes:'Persistent notes',tags:'workshop'});edit(l,a.id,'star',true);
  const before=l.detail(a.id);
  const items=[before.asset,l.asset(b.id)];
  fail=true;
  assert.throws(()=>l.edit({action:'archive',items,value:true}),/full disk/);
  assert.equal(l.overview().counts.archived,0);assert.equal(l.asset(a.id).generation,before.asset.generation);
  fail=false;const result=l.edit({action:'archive',items,value:true});assert.equal(l.browse({}).total,0);
  assert.throws(()=>edit(l,b.id,'current',a.rev),/does not belong/);
  assert.throws(()=>l.run('DELETE FROM assets WHERE id=?',a.id),/Archive/);
  const r=f.reopen();
  assert.equal(r.browse({scope:'archived',query:'workshop'}).total,1);
  await assert.rejects(r.ingest(src,{duplicate:'reuse'}),/archived/);
  assert.equal(r.overview().counts.archived,2);
  r.edit({action:'archive',items:result.items,value:false});
  const after=r.detail(a.id);
  for(const prop of ['current','id','star','folder','notes','tags'])assert.equal(before.asset[prop],after.asset[prop]);
  assert.deepEqual(before.members,after.members);assert.deepEqual(before.history,after.history);
  assert.equal((await r.audit()).count,0);
});
test('Checkout edits branch on a changed base. Capturing identical saved bytes is declined.',async t=>{
  const f=unit(t),l=f.store;
  const item=await l.ingest(f.put('notes.txt','initial'));
  const working=await l.checkout(item.id,item.rev);assert((await l.checkout(item.id,item.rev)).resumed);
  await assert.rejects(l.capture(item.id,item.rev,working.work),/No saved changes/);
  const next=await l.ingest(f.put('v2.txt','updated'),{asset:item.id,base:item.rev});
  fs.writeFileSync(working.file,'parallel edit');
  const branch=await l.capture(item.id,item.rev,working.work);
  assert(branch.branch);assert.equal(l.asset(item.id).current,next.rev);
  assert.equal(l.revision(item.id,branch.rev).base,item.rev);
  edit(l,item.id,'current',item.rev);
  assert.equal(l.detail(item.id).history.length,3);
  const read=async rev=>fs.readFileSync((await l.exportPackage(item.id,rev,f.home)).file,'utf8');
  assert.equal(await read(branch.rev),'parallel edit');assert.equal(await read(next.rev),'updated');assert.equal(await read(item.rev),'initial');
});


for(const phase of ['afterPublish','beforeCommit']){
  test('A forced process exit at '+phase+' cannot publish a partial revision or duplicate a retried job',async t=>{
    const f=unit(t),job=uuid(),payload=f.put('payload.bin',crypto.randomBytes(32*1024));
    f.store.close();
    const v=spawnSync(process.execPath,[p.resolve('tests/crash-child.cjs'),f.home,phase,job],{windowsHide:true,encoding:'utf8',timeout:15000});
    assert.equal(v.status,77,v.stderr);
    const l=f.reopen();
    assert.equal(l.overview().counts.total,0);assert.equal(l.jobs()[0].state,'interrupted');
    assert(l.recovery.some(v=>v.action==='isolated'));
    const report=await l.audit();assert(report.unreferenced>=2);assert.equal(report.count,0);
    const result=await l.ingest(payload,{job});assert(result.id);
    const second=await l.ingest(payload,{job});
    assert.equal(result.id,second.id);assert.equal(result.rev,second.rev);
    assert.equal(l.overview().counts.revisions,1);assert.equal((await l.audit()).unreferenced,0);
    assert.equal(hash((await l.exportPackage(result.id,result.rev,f.home)).file),hash(payload));
  });
}
test('An older restored catalogue cannot silently roll back an open library. A missing root remains offline.',async t=>{
  const f=unit(t),l=f.store;
  const a=await l.ingest(f.put('first.txt','first'));
  fs.copyFileSync(p.join(f.root,'catalog.sqlite'),p.join(f.home,'older.db'));
  edit(l,a.id,'metadata',{notes:'committed'});
  assert.throws(()=>new Library(f.root),/in use/);
  l.close();
  assert.throws(()=>new Library(f.root,{expected:uuid()}),/identity/);
  fs.copyFileSync(p.join(f.home,'older.db'),p.join(f.root,'catalog.sqlite'));
  assert.throws(()=>new Library(f.root),/older/);
  const offline=p.join(f.home,'gone');
  assert.throws(()=>new Library(offline),/unavailable/);
  assert.equal(fs.existsSync(offline),false);
});
test('Backup retains working edits, read-only pins and archived data, then rejects corrupted bytes or a damaged index',async t=>{
  const f=unit(t),l=f.store;
  const source=f.put('old.txt','correct');
  const a=await l.ingest(source);
  const work=await l.checkout(a.id,a.rev),pin=await l.checkout(a.id,a.rev,'pin');
  fs.writeFileSync(work.file,'not captured');
  edit(l,a.id,'archive',true);
  const snap=await backup(l,f.home);
  await assert.rejects(restore(snap.dir,l.root),/new folder/);
  const restored=await restore(snap.dir,p.join(f.home,'restored'),{expected:l.uuid});
  const copy=new Library(restored.dir);
  try{
    assert(copy.asset(a.id).archive);
    assert.equal(fs.readFileSync(p.join(restored.dir,'Working',work.work,'old.txt'),'utf8'),'not captured');
    assert.equal(hash(p.join(restored.dir,'Pins',pin.work,'old.txt')),hash(source));
    assert.equal((await copy.audit()).count,0);
  }finally{copy.close()}
  const m=l.members(a.rev)[0],blob=l.blobs.path(m.hash);
  fs.writeFileSync(blob,'changed');
  await assert.rejects(l.audit(),/issues/);assert(l.jobs()[0].id);
  assert.equal(l.jobReport(l.jobs()[0].id).result.count,1);
  assert.equal(l.browse({scope:'archived',filter:'issues'}).total,1);
  await assert.rejects(l.exportPackage(a.id,a.rev,f.home,{folder:'broken'}),/mismatch|SHA-256/);
  assert.equal(fs.existsSync(p.join(f.home,'broken')),false);
  await assert.rejects(backup(l,f.home),/mismatch|SHA-256/);
  const actual=p.join(snap.dir,'Library',p.relative(l.root,blob));
  fs.writeFileSync(actual,'corrupt');
  const dest=p.join(f.home,'unsafe');
  await assert.rejects(restore(snap.dir,dest),/mismatch|SHA-256/);
  assert(!fs.existsSync(dest));
  fs.appendFileSync(p.join(snap.dir,'Backup.json'),'\n');
  await assert.rejects(restore(snap.dir,dest),/index is damaged/);
  assert(!fs.existsSync(dest));assert.equal(fs.readFileSync(source,'utf8'),'correct');
});
test('Catalogue operations retain nested searches, indexed notes, archived membership and saved filters',async t=>{
  const f=unit(t),l=f.store;
  const folder=(name,parent='')=>l.organise({action:'folder',name,parent}).id;
  const first=folder('New category'),sub=folder('Lower',first);
  assert.throws(()=>l.organise({action:'moveFolder',id:first,parent:sub}),/cycle|loop|nested/i);
  const a=await l.ingest(f.put('Café.txt','v1'),{folder:sub});
  edit(l,a.id,'metadata',{notes:'ÉMERAUDE <strong> notes',tags:'coloured, wood',attributes:{author:'Maria',licence:'Studio licence'}});
  l.organise({action:'renameFolder',id:first,name:'Fruit market'});
  const set=l.organise({action:'newSet',name:'Collection'}).id;
  edit(l,a.id,'collect',set);
  for(const query of ['Fé','f','CAFÉ','e\u0301meraude','Fruit market','strong','lower','Maria']){
    assert.equal(l.browse({query}).total,1,query);
  }
  assert.equal(l.browse({folder:first,query:'fruit market'}).rows[0].id,a.id);
  assert.equal(l.browse({tag:'wood',licence:'studio',author:'maria',type:'txt',set}).total,1);
  const older=l.detail(a.id);edit(l,a.id,'star',true);
  assert.throws(()=>l.edit({id:a.id,generation:older.asset.generation,action:'star',value:false}),/changed/);
  l.organise({action:'saveSearch',name:'Filtered',query:{folder:first,query:'fruit'}});
  edit(l,a.id,'archive',true);
  assert.throws(()=>l.organise({action:'removeFolder',id:sub}),/empty/);
  const x=f.reopen();
  assert.equal(x.browse({...x.overview().saved[0].query,scope:'archived'}).rows[0].id,a.id);
  assert.equal(x.browse({set,scope:'archived'}).total,1);
  assert.equal(x.browse({scope:'stars'}).total,0);
});
test('Receipts must bind target, project, revision, seal and acceptance time before the app records success',async t=>{
  const f=unit(t),l=f.store;
  const a=await l.ingest(f.put('model.obj','v 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n'));
  const h=await makeHandoff(l,{id:a.id,rev:a.rev,target:'blender',operation:'import'});
  const q=readSigned(l,h.file);
  const valid={...q,status:'imported',accepted:Date.now(),completed:Date.now()+100};
  const receipt=p.join(f.root,'Bridge','Receipts',q.id+'.json');
  for(const change of [{revision:uuid()},{project:'other'},{target:'unreal'},{seal:'9'.repeat(64)},{accepted:q.expires+1},{operation:'texture'},{status:'done'}]){
    fs.writeFileSync(receipt,sign(l,{...valid,...change}));
    assert(reviewReceipts(l)[0].error);assert(!l.one('SELECT 1 FROM receipts WHERE id=?',q.id));
  }
  fs.writeFileSync(receipt,sign(l,valid));assert.equal(reviewReceipts(l)[0].status,'imported');assert.equal(reviewReceipts(l).length,0);
});
test('An unexpected package file added between review and acceptance invalidates the original review',async t=>{
  const f=unit(t),source=f.put('tree/primary.bin','a');
  const {plan,fingerprint}=await f.store.previewPlan(source,{whole:true});
  f.put('tree/extra.bin','b');
  await assert.rejects(f.store.ingest(source,{plan,expected:fingerprint}),/changed/);
  assert.equal(f.store.overview().counts.total,0);
});


test('A second read detects reduced layer coverage, missing skinning, parents, clips and unresolved resources',()=>{
  const {differences,requiredLosses}=require('../src/core/converter.cjs');
  const a={objects:3,meshes:2,parents:2,actions:['Idle','Walk'],uvSets:2,uvCoverage:[2,2],imageRefs:2,slots:4,skinMeshes:1,fps:24};
  const b={...a,parents:1,actions:['Idle','Run'],uvCoverage:[2,1],imageRefs:1,slots:3,skinMeshes:0,fps:30,unavailable:['missing.tga']};
  const diff=differences(a,b);
  const names=requiredLosses(diff).map(x=>x.field).sort();
  assert.deepEqual(names,['parents','actions','uvCoverage','imageRefs','slots','skinMeshes','unavailable'].sort());
  assert(requiredLosses(diff,true).some(x=>x.field==='fps'));
  assert.deepEqual(requiredLosses(differences(a,{...a})),[]);
});


test('Hash-named displays are re-read with the declared format. Sheen is supported, unknown features and external paths are blocked',async t=>{
  const f=unit(t);
  const {inspectAsync}=require('../src/core/inspect.cjs');
  const create=(name,extensions,more={})=>{
    const json=JSON.stringify({asset:{version:'2.0'},nodes:[{}],scenes:[{nodes:[0]}],scene:0,extensionsUsed:extensions,...more});
    const chunk=Buffer.from(json.padEnd(Math.ceil(json.length/4)*4,' '));
    const header=Buffer.alloc(20);
    header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(20+chunk.length,8);
    header.writeUInt32LE(chunk.length,12);header.write('JSON',16);
    return f.put(name,Buffer.concat([header,chunk]));
  };
  const safe=create('12edac',['KHR_materials_sheen'],{materials:[{extensions:{KHR_materials_sheen:{sheenColorFactor:[.2,.5,.2]}}}]});
  assert((await inspectAsync(safe,{},'glb')).info.playable);
  const unknown=create('11dfed',['AL2_test_missing_decoder']);
  assert.equal((await inspectAsync(unknown,{},'glb')).info.playable,false);
  const outside=create('77e2d2',['KHR_materials_sheen'],{images:[{uri:'not-in-package.png'}]});
  assert.equal((await inspectAsync(outside,{},'glb')).info.playable,false);
  assert.throws(()=>inspectAsync(safe,{},'blend'),/Invalid stored preview type/);
  assert.equal((await inspectAsync(f.put('0d1aa2','broken'),{},'glb')).info.invalid,true);
});


test('Blender swatches are temporary, match two exact names and leave the raw GLB and custom displays intact',async()=>{
  const {previewSwatches,needsSwatches}=await import('../src/native-colours.js');
  const {Color}=await import('../src/three/build/three.module.min.js');
  assert.equal(needsSwatches({ext:'blend',info:{}},{role:'preview'},false),true);
  for(const [ext,role,direct,info] of [['blend','display',false,{}],['blend','preview',true,{}],['glb','preview',false,{}],['blend','preview',false,{linked:1}],['blend','preview',false,{newer:true}]]){
    assert.equal(needsSwatches({ext,info},{role},direct),false);
  }
  const source=[{name:'Copper',viewport:[.75,.35,.1,.5]},{name:'Onyx',viewport:[.1,.12,.13,1]}];
  const defs=[{name:'Copper'},{name:'Onyx'}];
  const active=defs.map(({name})=>({isMeshStandardMaterial:true,name,color:new Color(1,1,1),opacity:1}));
  const model={scene:{traverse:fn=>active.forEach(material=>fn({material,isMesh:true}))},
    parser:{json:{materials:defs},associations:new Map(active.map((m,i)=>[m,{materials:i}]))}};
  const before=JSON.stringify({defs,source});
  const map=previewSwatches(model,source);
  assert(map.automatic);assert.equal(map.names.size,2);
  map.set(true);assert.deepEqual(active[0].color.toArray(),[.75,.35,.1]);assert.equal(active[0].opacity,1);
  map.set(false);assert.deepEqual(active[0].color.toArray(),[1,1,1]);assert.equal(JSON.stringify({defs,source}),before);
  defs[0].pbrMetallicRoughness={baseColorFactor:[1,1,1,1]};
  assert.equal(previewSwatches(model,source).automatic,false);
  assert.equal(previewSwatches(model,[...source,source[1]]),null);
  active[1].map={};assert.equal(previewSwatches(model,source),null);delete active[1].map;
  active[1].vertexColors=true;assert.equal(previewSwatches(model,source),null);delete active[1].vertexColors;
  assert.equal(previewSwatches(model,[{name:'Onyx',viewport:[0,1,NaN,1]}]),null);
  defs[0].pbrMetallicRoughness={baseColorTexture:{index:0}};
  defs[1].name='ONYX';assert.equal(previewSwatches(model,source),null);
  defs[1].name='Onyx';defs[0].name='Onyx';assert.equal(previewSwatches(model,source),null);
});


test('Needs review includes validator warnings and saved issues in both navigation paths',async t=>{
  const f=unit(t),l=f.store;
  const create=async n=>{
    const src=f.put(n+'.obj','v 0 0 0\nv 1 0 0\nv 0 '+n+' 0\nf 1 2 3\n');
    const plan=await l.plan(src);
    plan.state='complete';plan.issues=n===1?[]:['Check material'];plan.info.validation={warnings:n===1?1:0};
    return l.ingest(src,{plan});
  };
  const a=await create(1);await create(2);
  for(const n of [2,1]){
    assert.equal(l.browse({scope:'review'}).total,n);
    assert.deepEqual(l.browse({scope:'review'}),l.browse({filter:'attention'}));
    if(n===2)edit(l,a.id,'archive',true);
  }
});
test('Scheduled backups survive restart, independently restore and never share live or editable files',async t=>{
  const {Recovery}=require('../src/core/recovery.cjs');
  const f=unit(t),l=f.store,path=p.join(f.home,'dest');fs.mkdirSync(path);
  const entry=await l.ingest(f.put('entry.xyz',crypto.randomBytes(4000)),{acceptIncomplete:true});
  const b=l.members(entry.rev)[0],relative=p.relative(f.root,l.blobs.path(b.hash));
  const mutable='Working/edited.xyz';f.put('store/'+mutable,'before');
  let now=Date.now();const opt={now:()=>now};
  let r=new Recovery(l,f.home,opt);
  assert.equal((await r.tick()).enabled,false);
  assert.throws(()=>r.configure({enabled:true,folder:l.root,period:1}),/outside/);
  r.configure({enabled:true,folder:path,period:1});
  const first=(await r.tick()).last;
  assert(first.full);assert.equal(first.shared,0);
  r=new Recovery(l,f.home,opt);
  assert.equal((await r.tick()).last.dir,first.dir);
  const secondAsset=await l.ingest(f.put('new.xyz','another original'),{acceptIncomplete:true});
  f.put('store/'+mutable,'after');now+=3601000;
  const second=(await r.tick()).last;
  assert(second.shared>=2);assert(second.sharedBytes>=b.bytes);assert(!second.full);
  const file=(pt,rel)=>p.join(pt.dir,'Library',rel);
  const inode=file=>fs.statSync(file,{bigint:true}).ino;
  assert.notEqual(inode(l.blobs.path(b.hash)),inode(file(first,relative)));
  assert.equal(inode(file(first,relative)),inode(file(second,relative)));
  assert.notEqual(inode(file(first,mutable)),inode(file(second,mutable)));
  assert.equal(fs.readFileSync(file(first,mutable),'utf8'),'before');
  for(const [i,pt] of [first,second].entries()){
    const dest=p.join(f.home,'copy'+i);await restore(pt.dir,dest,{expected:l.uuid});
    const copy=new Library(dest,{readOnly:true});
    try{assert.equal(copy.overview().counts.total,i+1);if(i)assert(copy.asset(secondAsset.id));assert.equal(new Recovery(copy,f.home,opt).status().enabled,false)}finally{copy.close()}
  }
  fs.writeFileSync(file(second,relative),'corrupt synthetic backup only');
  const repaired=(await r.tick(true)).last;assert.equal(repaired.fallbacks,1);
  assert.equal(hash(file(repaired,relative)),b.hash);assert.equal(hash(l.blobs.path(b.hash)),b.hash);
  for(let i=0;i<5;i++)await r.tick(true);
  assert(r.status().last.full);assert.equal(r.status().last.shared,0);
  const saved=r.status().last.dir;
  fs.renameSync(path,path+'-offline');now+=3601000;
  const failed=await r.tick();assert(failed.error);assert.equal(failed.last.dir,saved);
  fs.renameSync(path+'-offline',path);now+=301000;assert.equal((await r.tick()).error,null);
  r.configure({enabled:false});assert.equal(new Recovery(l,f.home,opt).status().enabled,false);
});
test('A corrupt live object cannot be concealed by a good earlier recovery point',async t=>{
  const {Recovery}=require('../src/core/recovery.cjs');
  const f=unit(t),l=f.store,r=new Recovery(l,f.home);
  const entry=await l.ingest(f.put('entry.xyz','original'),{acceptIncomplete:true});
  const b=l.members(entry.rev)[0],file=l.blobs.path(b.hash);
  r.configure({enabled:true,folder:f.home,period:6});
  const first=(await r.tick()).last;fs.writeFileSync(file,'modified');
  const result=await r.tick(true);
  assert.match(result.error,/SHA-256/);assert.equal(result.last.dir,first.dir);
  await restore(first.dir,p.join(f.home,'still-recovers'));
});


test('Guided repair reviews duplicate filenames, refuses changed choices and preserves source bytes',async t=>{
  const {Relink}=require('../src/core/relink.cjs');
  const f=unit(t),lib=f.store,wizard=new Relink(lib);
  const file=f.put('source/obj/base.obj','mtllib ../paints.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  f.put('source/paints.mtl','newmtl Stone\nmap_Kd -o 1 2 3 "images/Oak Bark.jpg"\n');
  const a=await lib.ingest(file,{root:p.join(f.home,'source'),whole:true,acceptIncomplete:true});
  const original=lib.detail(a.id),data=f.put('found/desired/Oak Bark.jpg','Stone source'),wrong=f.put('found/other/Oak Bark.jpg','Other texture');
  const before=hash(data);assert.equal(original.revision.state,'incomplete');
  const reviewed=await wizard.start(a),ticket=reviewed.ticket;
  assert.equal(reviewed.rows[0].target,'images/Oak Bark.jpg');
  const found=await wizard.locate({ticket,action:'folder',selected:p.join(f.home,'found')});
  assert.equal(found.rows[0].candidates.length,2);assert(!found.rows[0].candidates[0].src);
  const pick=found.rows[0].candidates.find(c=>c.label.startsWith('desired'));
  await assert.rejects(wizard.locate({ticket,action:'folder',selected:lib.root}),/outside/);
  assert.throws(()=>wizard.save({ticket,selections:[{index:0,token:'other'}]}),/no longer/);
  fs.appendFileSync(data,' edit');
  await assert.rejects(wizard.save({ticket,selections:[{index:0,token:pick.token}]}),/changed/i);
  assert.equal(lib.detail(a.id).history.length,1);
  const one=await wizard.locate({ticket,action:'file',selected:data,index:0});
  assert.equal(one.rows[0].candidates.length,1);
  const result=await wizard.save({ticket,selections:[{index:0,token:one.rows[0].candidates[0].token}]});
  assert(result.branch);assert.equal(lib.asset(a.id).current,a.rev);
  const fixed=lib.detail(a.id,result.rev);
  assert.equal(fixed.revision.state,'complete');assert.equal(fixed.revision.base,a.rev);
  assert.equal(fixed.members.find(m=>m.rel==='images/Oak Bark.jpg').hash,hash(data));
  for(const m of original.members)assert.equal(fixed.members.find(i=>i.rel===m.rel).hash,m.hash);
  assert.notEqual(hash(data),before);assert.equal(fs.readFileSync(wrong,'utf8'),'Other texture');
  assert.equal((await lib.audit()).count,0);assert.equal(fs.readdirSync(p.join(lib.root,'Quarantine')).length,0);
});
test('Guided repair cannot write a parent traversal or a path from a different ticket',async t=>{
  const {Relink}=require('../src/core/relink.cjs');
  const f=unit(t),lib=f.store,wizard=new Relink(lib);
  const a=await lib.ingest(f.put('package/a.obj','mtllib ../outside.mtl\n'),{acceptIncomplete:true});
  const state=await wizard.start(a);assert(!state.rows[0].target);assert(state.rows[0].issue);
  await assert.rejects(wizard.locate({ticket:state.ticket,action:'file',index:0,selected:f.put('ext/p.mtl','newmtl New')}),/repairable/);
  assert.equal(lib.detail(a.id).history.length,1);
  wizard.command({ticket:state.ticket,action:'cancel'});
  assert.throws(()=>wizard.save({ticket:state.ticket,selections:[]}),/expired/);
});
test('Relink decodes glTF member names, checks expected size and reports duplicate storage savings',async t=>{
  const {Relink}=require('../src/core/relink.cjs'),{DisplayCache,storage}=require('../src/core/display-cache.cjs');
  const f=unit(t),lib=f.store,wizard=new Relink(lib);
  const entry=f.put('source/a.gltf',{asset:{version:'2.0'},buffers:[{uri:'data/mesh%20one.bin',byteLength:12}]});
  const a=await lib.ingest(entry,{acceptIncomplete:true});
  const state=await wizard.start(a);assert.equal(state.rows[0].target,'data/mesh one.bin');
  const at={ticket:state.ticket,index:0,action:'file'};
  await assert.rejects(wizard.locate({...at,selected:f.put('new/a.bin','invalid')}),/extension and size/);
  const files=await wizard.locate({...at,selected:f.put('new/correct.bin',Buffer.alloc(12))});
  const restored=await wizard.save({...at,selections:[{index:0,token:files.rows[0].candidates[0].token}]});
  assert.equal(lib.detail(a.id,restored.rev).revision.info.validation.errors,0);
  const cards=new DisplayCache(lib,f.home),s=await storage(lib,cards);
  assert.equal(s.stored,lib.overview().counts.stored);
  assert(s.savings>=fs.statSync(entry).size);assert.equal(s.cache.bytes,0);
  fs.writeFileSync(p.join(cards.root,'otherfile.txt'),'Leave this alone');
  await cards.measure(true);assert(fs.existsSync(p.join(cards.root,'otherfile.txt')));
});


test('Large catalogue opens for browsing while every mutation waits for verification',async t=>{
  const f=unit(t),a=await f.store.ingest(f.put('simple.txt','keeper'));
  f.store.close();const l=f.store=new Library(f.root,{browseDuringCheck:true,checkThreshold:0});
  assert(l.startupPending);assert.equal(l.overview().counts.total,1);assert.equal(l.browse({}).rows[0].id,a.id);
  assert.throws(()=>edit(l,a.id,'archive',true),/Verifying/);
  assert.throws(()=>l.schedule('test','blocked',()=>{}),/Verifying/);
  assert.throws(()=>l.run('DELETE FROM jobs'),/Verifying/);
  assert.throws(()=>l.db.exec("UPDATE assets SET name='forbidden'"),/readonly|read-only/i);
  assert(await l.ready,l.startupError);assert(!l.startupPending);
  edit(l,a.id,'archive',true);assert(l.asset(a.id).archive);
});
test('An inconsistent large catalogue stays read-only and staging is untouched',async t=>{
  const f=unit(t),a=await f.store.ingest(f.put('one.txt','fixture'));
  f.store.db.exec("PRAGMA foreign_keys=OFF;UPDATE assets SET current='missing-reference';");
  const dir=p.join(f.root,'Staging',uuid());fs.mkdirSync(dir);
  f.store.close();const l=f.store=new Library(f.root,{browseDuringCheck:true,checkThreshold:0});
  assert.equal(await l.ready,false);
  assert.match(l.startupError,/references|Broken current/i);
  assert(fs.existsSync(dir));assert.throws(()=>edit(l,a.id,'archive',true),/locked/);
  assert.throws(()=>l.schedule('Backup','blocked',()=>{}),/locked/);
  assert.equal(l.one('PRAGMA query_only').query_only,1);
});

