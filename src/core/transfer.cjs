'use strict';
const {createHmac,randomBytes,timingSafeEqual}=require('node:crypto');
const {fs,f,path,id,check,clock,key,logical,normal,at,mkdir,fresh,writeNew,resolveChecked,hash,digest,verify,inside}=require('./files.cjs');
const {onlySource}=require('./library.cjs');
const bridge=path.resolve(__dirname,'../bridge');
const pluginParts=['AssetLibrary2.uplugin','Content/Python/init_unreal.py','Content/Python/al2_unreal.py','Content/Python/al2_envelope.py'];
function secret(lib){
  const dir=mkdir(at(lib.root,'Bridge'));
  const p=at(dir,'session.key');
  if(!fs.existsSync(p))writeNew(p,randomBytes(32));
  resolveChecked(p,'file');const key=fs.readFileSync(p);check(key.length===32,'Invalid bridge pairing key');return key;
}
function sign(lib,msg){
  const body=Buffer.from(JSON.stringify(msg),'utf8');
  return JSON.stringify({body:body.toString('base64'),mac:createHmac('sha256',secret(lib)).update(body).digest('hex')});
}
function readSigned(lib,p){
  resolveChecked(p,'file');
  check(fs.statSync(p).size<8*1024*1024,'Oversized bridge receipt');
  const env=JSON.parse(fs.readFileSync(p,'utf8'));
  const msg=Buffer.from(env.body,'base64');
  const mac=createHmac('sha256',secret(lib)).update(msg).digest();
  check(/^[a-f0-9]{64}$/.test(env.mac)&&timingSafeEqual(mac,Buffer.from(env.mac,'hex')),'Receipt does not match the sending library');
  return JSON.parse(msg);
}
function projectPaths(lib,project){
  const file=resolveChecked(project,'file');
  check(/\.uproject$/i.test(file),'Choose a .uproject file');
  const dir=path.dirname(file);
  for(const r of lib.protected)check(!inside(r,dir),'Choose a separate Unreal project');
  const plugin=path.join(dir,'Plugins','AssetLibrary2'),saved=path.join(dir,'Saved','AssetLibrary2');
  resolveChecked(plugin,null,true);resolveChecked(saved,null,true);
  return {file,dir,plugin,saved};
}
async function installUnreal(lib,q){
  const p=projectPaths(lib,q.project);
  check(!fs.existsSync(p.plugin)&&!fs.existsSync(p.saved),'Existing plugin or settings found. Nothing was overwritten.');
  const src=path.join(bridge,'Unreal');
  const parent=mkdir(path.dirname(p.plugin)),stage=fresh(path.join(parent,'.al-staging-'+id()));
  for(const rel of pluginParts){
    const file=resolveChecked(at(src,rel),'file');
    writeNew(at(stage,rel),fs.readFileSync(file));
    await verify(at(stage,rel),await digest(file));
  }
  mkdir(path.dirname(p.saved));fresh(p.saved);
  writeNew(at(p.saved,'link.json'),JSON.stringify({schema:1,project:p.file,library:lib.uuid,root:lib.root},null,2));
  check(!fs.existsSync(p.plugin),'Plugin folder appeared before install');
  await f.rename(stage,p.plugin);
  return {message:'Project plugin added. Enable Python and Editor Scripting Utilities, then reopen the project.'};
}
async function checkProject(lib,q){
  const p=projectPaths(lib,q.project);
  const config=at(p.saved,'link.json');
  check(fs.existsSync(config),'No matching plugin. Add it to this project first.');
  const pairing=JSON.parse(fs.readFileSync(resolveChecked(config,'file'),'utf8'));
  check(pairing.library===lib.uuid&&path.relative(pairing.root,lib.root)===''&&path.relative(pairing.project,p.file)==='','Project is paired to a different library');
  for(const rel of pluginParts)await verify(at(p.plugin,rel),await digest(at(path.join(bridge,'Unreal'),rel)));
  return p;
}
async function makeHandoff(lib,q){
  const r=lib.revision(q.id,q.rev);
  const direct=q.target==='unreal-drag';
  check(['file','blender','unreal','unreal-drag'].includes(q.target),'Unsupported target');
  const link=q.operation==='link';
  if(q.target!=='file'){
    check(!r.info.invalid && r.state!=='incomplete','Missing or invalid input. Inspect the original package before transfer.');
    const allowed=q.target==='blender'?['blend','gltf','glb','fbx','obj','stl','ply','png','jpeg','jpg','webp','bmp']:['fbx','glb','obj','png','jpg','jpeg'];
    check(allowed.includes(r.ext),'This format needs an explicit conversion or manual export');
    if(direct)check(q.operation==='import'&&(!['glb','gltf'].includes(r.ext)||r.info.playable&&!r.info.validation?.errors),'Choose a supported importable scene or texture');
    if(q.target==='unreal'||direct)check(!r.info.bones&&!r.info.actions?.length,'Animated and skeletal assets require manual import and target review');
    const operations=direct?['import']:r.kind==='image'?['texture']:q.target==='unreal'?['import','place']:r.ext==='blend'?['append','link']:['import'];
    check(operations.includes(q.operation),'Unsupported transfer mode for this asset and host');
    check(!r.info.newer,'This file requires a newer Blender. Use the original with a compatible version.');
    check(Number.isInteger(q.slot??0)&&Number(q.slot??0)>=0&&Number(q.slot??0)<256,'Choose a valid material slot');
    if(link||q.operation==='append')check(q.target==='blender'&&r.ext==='blend','Select a native BLEND revision');
    if(q.operation==='texture')check(r.kind==='image','Choose a texture');
  }
  const project=q.target==='unreal'?await checkProject(lib,q):null;
  const subject=lib.asset(q.id).name;
  return lib.schedule('Prepare '+q.target,subject+' · r'+r.seq,async h=>{
    const d=await lib.checkSeal(q.id,q.rev);
    const built=await lib.materialise(q.id,q.rev,link?'pin':'transfer',h);
    if(direct){
      const files=onlySource(d.members);
      check(files.length<=2000,'Use Export for large packages.');
      const marks=files.map(m=>{const file=resolveChecked(at(built.dir,m.rel),'file');return {file,mark:require('./files.cjs').stamp(file).mark}});
      const expires=Date.now()+15*60000;
      lib.receipt(r.id,'Unreal drag prepared',{revision:r.id,seal:r.seal,entry:r.entry,files:files.length,expires,status:'Prepared only. Verify import in the Unreal Content Browser.'});
      // Keep file paths out of the durable job report. Pass them directly to the desktop broker.
      const info={...built,expires,role:'Unreal file',message:'Verified copy ready. Check import options and materials in Unreal before saving.'};
      h.finish(info);return {...info,marks};
    }
    if(q.target==='file')return {...built,role:'selected file',message:'Drag the verified copy or reveal the package in Explorer.'};
    const request={schema:2,id:built.work,library:lib.uuid,seal:r.seal,role:'source',asset:q.id,revision:r.id,seq:r.seq,name:subject,
      target:q.target,project:project?.file||'',operation:q.operation,collection:q.collection||'',expires:Date.now()+15*60000,
      entry:r.entry,root:link?'Pins':'Transfers',files:onlySource(d.members).map(i=>({rel:i.rel,bytes:i.bytes,hash:i.hash})),
      policy:{includeLighting:q.includeLighting!==false||link,uv:String(q.uv||'').slice(0,128),profile:r.kind==='image'?'texture':q.target==='unreal'?'static mesh':'native or exchange',placement:q.atCursor===true,slot:Math.max(0,Math.min(255,Math.floor(Number(q.slot)||0))),colour:q.colour==='Non-Color'?'Non-Color':'sRGB'}};
    check(request.files.length<=30000&&Buffer.byteLength(JSON.stringify(request))<5500000,'Too many files for an editor transfer. Use Export instead.');
    check(typeof request.collection==='string'&&request.collection.length<500);
    const dir=mkdir(at(lib.root,'Bridge/Requests'));
    mkdir(at(lib.root,'Bridge/Receipts'));
    const file=at(dir,built.work+'.alasset');
    writeNew(file,sign(lib,request));
    lib.receipt(r.id,'pending '+q.target,{request:request.id,operation:q.operation,project:request.project,expires:request.expires,seal:r.seal,subject});
    return {file,dir,request:request.id,expires:request.expires,role:'selected file',message:'Ready for '+(q.target==='blender'?'the Blender session':'the chosen Unreal project')+' for 15 minutes.'};
  });
}
function reviewReceipts(lib){
  if(lib.active?.op==='Backup')return [];
  const dir=path.join(lib.root,'Bridge','Receipts');if(!fs.existsSync(dir))return [];
  resolveChecked(dir,'dir');
  const found=[];
  for(const s of fs.readdirSync(dir).filter(t=>/^[a-f0-9-]{36}\.json$/i.test(t))){
    const rid=key(s.slice(0,-5));
    if(lib.one('SELECT 1 FROM receipts WHERE id=?',rid))continue;
    try{
      const payload=readSigned(lib,at(dir,s));
      const ticket=readSigned(lib,at(lib.root,'Bridge/Requests/'+rid+'.alasset'));
      check(ticket.id===rid&&ticket.library===lib.uuid&&payload.schema===2,'Invalid receipt schema');
      for(const field of ['id','library','asset','revision','target','project','seal','operation'])check(payload[field]===ticket[field],'Receipt identity mismatch');
      check(payload.seal===lib.revision(payload.asset,payload.revision).seal&&Number.isSafeInteger(payload.accepted)&&payload.accepted>=ticket.expires-905000&&payload.accepted<=ticket.expires&&payload.completed>=payload.accepted,'Receipt refers to an expired or replaced payload');
      check(['imported','placed','linked','failed','applied'].includes(payload.status),'Unknown receipt state');
      lib.write('receipt',{rid,target:payload.target},()=>lib.run('INSERT INTO receipts VALUES(?,?,?,?,?)',rid,payload.revision,clock(),payload.target+' '+payload.status,JSON.stringify(payload)));
      found.push({id:payload.asset,rev:payload.revision,status:payload.status,target:payload.target});
    }catch(e){found.push({error:e.message})}
  }
  return found;
}
module.exports={makeHandoff,reviewReceipts,installUnreal,checkProject,sign,readSigned};

