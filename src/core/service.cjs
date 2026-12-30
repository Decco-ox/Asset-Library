'use strict';
const {currentLevel}=require('./preview-levels.cjs');
const {Library,onlySource,errMsg}=require('./library.cjs');
const {fs,f,path,check,clock,id,hash,key,at,inside,resolveChecked,stamp,verify,writeNew,mkdir}=require('./files.cjs');
const {webImages,ext}=require('./resolver.cjs');
const {backup}=require('./maintenance.cjs');
const {processAsset,readable}=require('./converter.cjs');
const {inspectAsync,viewportAsync}=require('./inspect.cjs');
const {makeHandoff,reviewReceipts,installUnreal}=require('./transfer.cjs');
const send=msg=>process.parentPort.postMessage(msg);
const tangents=require('./tangents.cjs');
const {Recovery}=require('./recovery.cjs'),{DisplayCache,storage}=require('./display-cache.cjs');
let lib,recovery,cards,recoveryTimer,relink,visual;
const tickets=new Map();
const verified=new Map();
const previewInfo=new Map();
function setup(o){
  check(!lib,'Library already open');
  const options={browseDuringCheck:true,expected:o.expected,protected:o.protected,runtime:o.runtime,progress:event=>send({event})};
  if(o.create)Library.init(o.root);
  lib=new Library(o.root,options);
  cards=new DisplayCache(lib,o.profile);
  visual=new (require('./visual-index.cjs').VisualIndex)(lib,cards);
  relink=new (require('./relink.cjs').Relink)(lib);
  recovery=new Recovery(lib,o.profile,{notify:event=>send({event})});
  const due=()=>{if(lib&&!lib.startupPending)recovery.tick().catch(e=>send({event:{recovery:{error:errMsg(e)}}}))};
  if(lib.startupPending){
    const current=lib;
    current.ready.then(ok=>{
      if(lib!==current)return;
      send({event:{startup:true,checking:false,error:current.startupError,isolated:current.recovery.length}});
      if(ok)due();
    });
  }
  recoveryTimer=setInterval(due,60000);recoveryTimer.unref();
  setTimeout(due,3500).unref();
  return {uuid:lib.uuid};
}
function checkEdit(){check(!lib.active||lib.active.op!=='Backup','Backup in progress. Retry when it finishes.')}
function mediaObject(asset,rev,role){
  const r=lib.revision(asset,rev),members=lib.members(rev),out=lib.outputs(rev);
  const current=x=>out.find(t=>t.role===x)||members.find(t=>t.role===x);
  const src=current('entry'),render=current('render');
  if(role==='render'||role==='thumb'&&render?.report.request?.useAsCard)return [render,'png'];
  if(role==='saved')return [current('thumb'),'png'];
  if(role==='thumb')return [current('thumb')||(webImages.has(r.ext)&&src),current('thumb')?'png':r.ext];
  if(role==='image'&&r.kind==='image'&&webImages.has(r.ext))return [src,r.ext];
  if(role==='scene'){
    if((r.ext==='glb'||r.ext==='gltf')&&r.info.playable)return [src,r.ext];
    return [current('display')||current('preview'),'glb'];
  }
  if(role==='proxy')return [current('display')||current('preview'),'glb'];
  if(role==='lod-basic'||role==='lod-standard')return [currentLevel(lib.detail(asset,rev),role),'glb'];
  throw Error('Image or scene is not available');
}
async function media(q){
  if(q.role==='thumb'&&lib.revision(q.id,q.rev).ext==='blend'&&!lib.outputs(q.rev).some(m=>m.role==='render'&&m.report.request?.useAsCard)){
    const cached=cards.read(q);if(cached)return cached;
  }
  const [m,type]=mediaObject(q.id,q.rev,q.role);check(m,'No preview for this version');
  const file=lib.blobs.path(m.hash);
  resolveChecked(file,'file');
  const token=stamp(file).mark;
  if(verified.get(m.hash)!==token){
    if(lib.startupPending||lib.readOnly)await verify(file,m);
    else await lib.checkBlob(m);
    check(token===stamp(file).mark,'File changed while being verified');
    if(verified.size>10000)verified.clear();
    verified.set(m.hash,token);
  }
  if(type==='glb'||type==='gltf'){
    check(m.bytes<=280*1024*1024,'Interactive scene exceeds the current display budget');
    if(!previewInfo.has(m.hash)){
      // A stored derivative can predate the current reader. Recheck the exact, hash-named
      // bytes once per session with their real type. Never downgrade source validation.
      const reported=m.role==='entry'?lib.revision(q.id,q.rev).info:null;
      const info=reported||(await inspectAsync(file,{},type)).info;
      check(info.playable&&!info.invalid&&!info.validation?.errors,'This scene needs a self-contained display preview');
      if(previewInfo.size>=4096)previewInfo.clear();
      previewInfo.set(m.hash,true);
    }
  }
  return {file,type,hash:m.hash,length:m.bytes};
}
// Viewport swatches are a display aid, never stored as a property of a GLB.
const viewportCache=new Map();
let viewportRead;
async function viewportPalette(q){
  const rev=lib.revision(q.id,q.rev);
  if(rev.ext!=='blend'||rev.info.newer||rev.info.linked)return [];
  const [display]=mediaObject(q.id,q.rev,'proxy');
  if(!display||display.role!=='preview'||display.hash!==q.previewHash)return [];
  const entry=lib.members(q.rev).find(t=>t.role==='entry');
  if(!entry||entry.problem||entry.bytes>128*1024**2)return [];
  const file=resolveChecked(lib.blobs.path(entry.hash),'file');
  const token=stamp(file).mark;
  const prior=viewportCache.get(entry.hash);
  if(prior?.mark===token)return prior.palette;
  if(viewportRead?.hash===entry.hash&&viewportRead.mark===token)return viewportRead.promise;
  viewportRead?.controller.abort();
  const controller=new AbortController(),hooks={signal:AbortSignal.any([controller.signal,AbortSignal.timeout(3000)])};
  const current={hash:entry.hash,mark:token,controller};
  viewportRead=current;
  current.promise=(async()=>{
    try{
      await verify(file,entry,hooks);
      const palette=await viewportAsync(file,hooks);
      if(hooks.signal.aborted||stamp(file).mark!==token)return [];
      if(viewportCache.size>=16)viewportCache.delete(viewportCache.keys().next().value);
      viewportCache.set(entry.hash,{mark:token,palette});
      return palette;
    }catch{return []}
    finally{if(viewportRead===current)viewportRead=null}
  })();
  return current.promise;
}
async function review(q){
  const output=[];
  return lib.schedule('Review','Import selection',async h=>{
    const inputs=await lib.review(q.paths,{signal:h.signal,mode:q.mode});
    check(inputs.length<=2000,'Choose up to 2,000 entries per reviewed batch');
    for(const [i,item] of inputs.entries()){
      h.check();h.stage('Reviewing '+(i+1)+' of '+inputs.length);
      try{
        const {plan,fingerprint,duplicates}=await lib.previewPlan(item.file,{root:q.root||item.root,whole:q.whole},h);
        const ticket=id();
        for(const [k,v] of tickets)if(Date.now()-v.issued>3600000)tickets.delete(k);
        check(tickets.size<8000,'Close an earlier import review before starting another');
        tickets.set(ticket,{plan,fingerprint,issued:Date.now()});
        output.push({ticket,entry:plan.entry,name:path.parse(item.file).name,count:plan.files.length,bytes:plan.bytes,duplicates,issues:plan.issues,state:plan.state,edges:plan.edges.slice(0,100)});
      }catch(e){h.check();output.push({error:errMsg(e),entry:path.basename(item.file)})}
    }
    // Tickets are process-local and should not become durable jobs or paths.
    h.finish({message:'Reviewed '+output.length+' items'});
    return output;
  });
}
async function accept(q){
  check(Array.isArray(q.items)&&q.items.length>0&&q.items.length<=2000,'Invalid batch');
  const output=[];
  for(const [i,request] of q.items.entries()){
    const item=tickets.get(key(request.ticket));
    try{
      check(item&&Date.now()-item.issued<3600000,'Review expired. Select this file again.');
      const {plan,fingerprint}=item;
      const value=await lib.ingest(at(plan.root,plan.entry),{plan,expected:fingerprint,asset:request.asset,base:request.base,folder:q.folder,
        name:request.name,label:request.label||'Original',acceptIncomplete:q.acceptIncomplete===true,duplicate:request.duplicate,job:request.ticket});
      output.push({...value,entry:plan.entry});
      if(!value.duplicates){
        tickets.delete(request.ticket);
        if(q.buildPreviews&&!value.reused&&readable.has(plan.ext)&&plan.state!=='incomplete'&&!plan.info.invalid&&!plan.info.playable){
          const args={asset:value.id,rev:value.rev,mode:'Preview'};
          lib.background.set(value.rev,args);
        }
      }
    }catch(e){output.push({error:errMsg(e),entry:item?.plan.entry});if(/cancelled/i.test(e.message))break}
  }
  for(const [k,params] of lib.background){lib.background.delete(k);processAsset(lib,params).then(()=>send({event:{previewReady:true,...params}})).catch(()=>{})}
  return output;
}
async function thumbnail(q){
  check(typeof q.png==='string'&&q.png.length<2300000&&q.png.startsWith('data:image/png;base64,'),'Invalid thumbnail');
  const data=Buffer.from(q.png.slice(22),'base64');
  check(data.length>=32&&data.toString('hex',0,8)==='89504e470d0a1a0a'&&data.readUInt32BE(16)<=1024&&data.readUInt32BE(20)<=1024,'Thumbnail must be a small PNG');
  const r=lib.revision(q.id,q.rev);
  if(lib.members(r.id).some(m=>m.role==='thumb')||lib.outputs(r.id).some(m=>m.role==='thumb'))return false;
  const digest=hash(data),file=lib.blobs.path(digest);
  const b={hash:digest,bytes:data.length};
  if(!fs.existsSync(file))writeNew(file,data);await verify(file,b);
  if(lib.active?.op==='Backup'||lib.outputs(r.id).some(m=>m.role==='thumb'))return false;
  lib.write('thumbnail',{rev:r.id},()=>lib.registerOutput(r.id,'thumb',b,'png',{recipe:'Three.js thumbnail'}));
  return true;
}
const commands={
  init:setup,overview:()=>({...lib.overview(),schedule:recovery.status(),tools:!!lib.opts.runtime,active:Array.from(lib.currentJobs.values()).map(({id,op,stage,subject,progress,total})=>({id,op,stage,subject,progress,total}))}),
  browse:q=>lib.browse(q),detail:q=>q.viewport===true?viewportPalette(q):lib.detail(q.id,q.rev),edit:q=>{checkEdit();return lib.edit(q)},organise:q=>{checkEdit();return lib.organise(q)},
  jobs:()=>lib.jobs(),jobReport:q=>lib.jobReport(q.id),previousDetails:q=>lib.previousDetails(key(q.id)),cancel:q=>lib.cancel(q.job),cancelReview:q=>{for(const t of q.tickets||[])tickets.delete(t);return true},
  recovery:q=>q.action==='configure'?recovery.configure(q):q.action==='run'?recovery.tick(true):recovery.status(),
  publication:q=>require('./publish.cjs').publication(lib,q),
  relink:q=>relink.command(q),
  tangents:q=>q.list?lib.many(`SELECT a.id,a.name,v.id AS rev,v.seq,v.bytes FROM assets a JOIN revisions v ON v.id=a.current
    WHERE a.archive=0 AND v.ext='glb' AND v.state<>'incomplete' AND coalesce(json_extract(v.info,'$.invalid'),0)=0
    AND EXISTS(SELECT 1 FROM json_each(v.info,'$.validation.messages') msg WHERE json_extract(msg.value,'$.code')='MESH_PRIMITIVE_GENERATED_TANGENT_SPACE')
    AND NOT EXISTS(SELECT 1 FROM revisions r WHERE r.base=v.id AND json_extract(r.recipe,'$.tool')=?)
    ORDER BY a.name COLLATE NOCASE LIMIT 250`,tangents.version):tangents.compatible(lib,q),
  visual:q=>visual.query(q),storage:async()=>({...await storage(lib,cards),visual:visual.measure()}),clearCards:()=>cards.measure(true),saveCard:q=>cards.save(q),
  review,accept,media,thumbnail,export:q=>lib.exportPackage(q.id,q.rev,q.dest,{acceptIncomplete:q.acceptIncomplete===true}),
  verify:q=>lib.audit(q.id,q.rev),checkout:q=>lib.checkout(q.id,q.rev,q.role||'copy'),
  workEntries:q=>lib.workEntries(q.id,q.rev,q.work),
  capture:q=>lib.capture(q.id,q.rev,q.work,q.label||'Captured edits',q.entry),
  studio:q=>processAsset(lib,q),backup:q=>backup(lib,q.dest),handoff:q=>makeHandoff(lib,q),
  receipts:()=>reviewReceipts(lib),plugin:q=>installUnreal(lib,q),
  revealWork:q=>{
    const r=lib.revision(q.id,q.rev),w=lib.one("SELECT * FROM work WHERE id=? AND rev=? AND role IN ('copy','edit')",key(q.work),r.id);
    check(w,'Working copy unavailable');return resolveChecked(at(lib.root,'Working/'+w.id+'/'+w.entry),'file');
  },
  close:()=>{check(lib.currentJobs.size===0&&!recovery.running,'Work is still running');clearInterval(recoveryTimer);visual.close();viewportRead?.controller.abort();viewportCache.clear();lib.close();lib=null;return true}
};
process.parentPort.on('message',async({data})=>{
  const {rid,op,q}=data;
  try{
    check(Object.hasOwn(commands,op)&&!!(lib||op==='init'),'Library operation is unavailable');
    if(lib&&(lib.startupPending||lib.startupError)&&!['overview','browse','detail','media','jobs','jobReport','previousDetails','storage','cancel','close'].includes(op)){
      if(op==='receipts'){send({rid,result:[]});return}
      if(op==='thumbnail'){send({rid,result:false});return}
      if(op!=='recovery'||q?.action!=='status')lib.writable();
    }
    const result=await commands[op](q||{});
    send({rid,result});
  }catch(e){send({rid,error:errMsg(e),report:e.report})}
});

