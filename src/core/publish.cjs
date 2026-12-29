'use strict';
const {fs,path,check,at,logical,key,unique,mkdir,resolveChecked,name,clock,verify}=require('./files.cjs');
const {sign,readSigned}=require('./transfer.cjs');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const operation='Publish from Blender';
function prepareInbox(lib){
  lib.writable();sign(lib,{purpose:'pair Blender session'});
  mkdir(at(lib.root,'Bridge/Publish'));return true;
}
function read(lib,id){
  check(uuid.test(key(id)),'Invalid publication ID');
  const request=readSigned(lib,at(lib.root,'Bridge/Publish/'+id+'.alpublish'));
  check(request.kind==='blender-publication'&&request.schema===1&&request.id===id&&request.library===lib.uuid,'Publish request belongs to another library');
  check(logical(request.entry).toLowerCase().endsWith('.blend'),'Expected a Blender scene');
  name(request.name,160);check(Array.isArray(request.files)&&request.files.length>0&&request.files.length<=2000);
  check(request.files.some(m=>m.rel===request.entry));
  unique(request.files.map(m=>m.rel));
  for(const m of request.files)check(/^[a-f0-9]{64}$/.test(m.hash)&&Number.isSafeInteger(m.bytes)&&m.bytes>=0,'Bad publication member');
  check(Array.isArray(request.warnings)&&request.warnings.length<=128&&request.warnings.every(w=>typeof w==='string'&&w.length<=512));
  return request;
}
function inbox(lib){
  const folder=at(lib.root,'Bridge/Publish');
  if(!fs.existsSync(folder))return [];
  resolveChecked(folder,'dir');
  const entries=[];
  for(const leaf of fs.readdirSync(folder)){
    if(!leaf.endsWith('.alpublish'))continue;
    const id=leaf.split('.')[0];
    if(!uuid.test(id)||leaf!==id+'.alpublish')continue;
    if(lib.one("SELECT id FROM jobs WHERE op=? AND id=? AND state='done'",operation,id))continue;
    try{
      const m=read(lib,id);
      entries.push({id,name:m.name,date:m.date,files:m.files.length,bytes:m.files.reduce((sum,x)=>sum+x.bytes,0),warnings:m.warnings.length});
    }catch(e){entries.push({id,error:String(e.message).slice(0,350)})}
    if(entries.length>=250)break;
  }
  return entries;
}
async function planPublication(lib,m,h){
  const root=resolveChecked(at(lib.root,'Working/'+m.id),'dir');
  const reference=new Map(m.files.map(t=>[t.rel,t]));
  const plan=await lib.plan(at(root,m.entry),{trusted:true,root,whole:true},h);
  check(plan.files.length===reference.size,'Files changed in the Blender inbox. Publish a new copy.');
  check(!plan.info.invalid,'Blender scene could not be read. Inspect the working copy and publish again.');
  h.stage('Verifying Blender publication',plan.bytes);
  for(const item of plan.files){
    const ref=reference.get(item.rel);check(ref,'Unexpected publication file.');
    check(fs.statSync(item.src).nlink===1,'A publication must contain independent copies');
    await verify(item.src,ref,h);item.hash=ref.hash;
  }
  for(const msg of m.warnings)if(!plan.issues.includes(msg))plan.issues.push(msg);
  if(m.warnings.length&&plan.state!=='incomplete')plan.state='unknown';
  return plan;
}
function publication(lib,q){
  if(q.action==='list')return inbox(lib);
  if(q.action==='prepare')return prepareInbox(lib);
  check(q.action==='review'||q.action==='accept','Unknown publication operation');
  const m=read(lib,q.publication),subject=m.name;
  if(q.action==='review')return lib.schedule('Review Blender copy',subject,async h=>{
    const plan=await planPublication(lib,m,h);
    const data={id:m.id,name:m.name,date:m.date,entry:m.entry,state:plan.state,issues:plan.issues,files:m.files.slice(0,120),count:m.files.length,bytes:plan.bytes,
      materials:plan.info.materials,objects:plan.info.objects,source:m.blender,linked:plan.info.linked};
    h.finish({message:'Reviewed '+m.files.length+' published files.'});return data;
  });
  return lib.schedule(operation,subject,async h=>{
    const plan=await planPublication(lib,m,h);
    check(!plan.issues.length||q.acknowledge===true,'Review the resource warnings before accepting this scene.');
    const asset=q.asset?key(q.asset):null;
    if(asset)lib.revision(asset,key(q.base));
    return lib.commitPlan(plan,{asset,base:asset?q.base:null,makeCurrent:!asset,folder:q.folder||'',name:q.name||m.name,
      label:'Published from Blender',duplicate:'separate',acceptIncomplete:q.acknowledge===true,publication:m.id,
      recipe:{type:'publish',tool:m.blender,publication:m.id,published:m.date,generated:false}},h);
  },m.id);
}
module.exports={publication,inbox,prepareInbox};

