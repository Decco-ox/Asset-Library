'use strict';
const {spawn}=require('node:child_process');
const {fs,f,path,clock,canon,id,hash,key,check,at,resolveChecked,logical,stamp,copyStable,verify,fresh,mkdir,writeNew,walk}=require('./files.cjs');
const {ext}=require('./resolver.cjs');
const {onlySource}=require('./library.cjs');
const {inspectAsync}=require('./inspect.cjs');
const workerDir=path.resolve(__dirname,'../worker');
const readable=new Set(['blend','obj','fbx','glb','gltf','stl','ply','abc','bvh','dae','usd','usda','usdc','usdz']);
function logTail(file,limit=65536){
  if(!fs.existsSync(file))return '';
  resolveChecked(file,'file');
  const fd=fs.openSync(file,'r');
  try{const size=fs.fstatSync(fd).size,n=Math.min(limit,size),b=Buffer.alloc(n);fs.readSync(fd,b,0,n,size-n);return b.toString('utf8')}finally{fs.closeSync(fd)}
}
async function cleanJob(lib,job) {
  const dir=resolveChecked(job,'dir');
  check(path.dirname(dir)===path.join(lib.root,'Staging')&&/^[0-9a-f-]{36}$/.test(path.basename(dir)),'Invalid scratch path');
  check(fs.existsSync(at(dir,'.job')),'Not a managed conversion job');
  // Only the unique private directory created by runTask is ever discarded.
  await f.rm(dir,{recursive:true,maxRetries:3,retryDelay:100});
}
async function runTask(lib,h,request,prepare) {
  const runtime=lib.opts.runtime;
  check(runtime&&fs.existsSync(path.join(runtime,'.al2-worker-runtime')),'Blender tools are unavailable. You can still use original files.');
  const job=fresh(at(lib.root,'Staging/'+id()));
  writeNew(at(job,'.job'),'');
  const input=fresh(at(job,'input')),out=fresh(at(job,'output')),folder=fresh(at(input,'package'));
  try{
    for(const n of ['task.py','studio.py','native_render.py'])await copyStable(path.join(workerDir,n),at(input,n));
    await prepare(folder);
    writeNew(at(input,'request.json'),JSON.stringify(request));
    h.check();h.stage('Blender · '+request.mode);
    const log=at(out,'worker.log');
    await new Promise((accept,reject)=>{
      const child=spawn(path.join(workerDir,'WorkerHost.exe'),[job,runtime],{windowsHide:true,stdio:['ignore','pipe','pipe']});
      let status='';for(const s of [child.stdout,child.stderr])s.on('data',b=>status=(status+b).slice(-4000));
      const stop=()=>child.kill(),timer=setTimeout(stop,375000);
      h.signal.addEventListener('abort',stop,{once:true});
      const done=()=>{clearTimeout(timer);h.signal.removeEventListener('abort',stop)};
      child.once('error',e=>{done();reject(e)});
      child.once('close',code=>{
        done();
        try{
          if(h.signal.aborted)return reject(Error('Conversion cancelled'));
          if(code!==0){
            const msg=logTail(path.join(out,'error.txt'),1200)||logTail(log,1000).split(/\r?\n/).filter(s=>/Error|Exception/i.test(s)).join('\n')||status;
            return reject(Error('Restricted Blender task failed. '+msg.trim().slice(0,1000)));
          }
          accept();
        }catch(e){reject(e)}
      });
    });
    const output=resolveChecked(at(out,'result.json'),'file');
    check(stamp(output).bytes<=16*1024**2,'Worker report exceeded its size limit');
    const report=JSON.parse(await f.readFile(output,'utf8'));
    check(report.mode===request.mode&&report.info,'Unexpected worker output');
    report.warnings=[...new Set(logTail(log,1024*1024).split(/\r?\n/).filter(t=>/\b(?:WARN(?:ING)?|ERROR)\b/i.test(t)).map(s=>s.trim().slice(0,450)))].slice(0,30);
    report.date=clock();report.security='Windows AppContainer · no network capability';
    return {report,job,out,cleanup:()=>cleanJob(lib,job)};
  }catch(e){await cleanJob(lib,job).catch(()=>{});throw e}
}
function differences(src,target){
  const fields=['objects','meshes','parents','vertices','triangles','materials','images','bones','rigs','modifiers','shapeKeys','uvSets','uvCoverage','actions','collections','fps','start','end','slots','activeMaterials','imageRefs','skinMeshes','drivers','scale','units','bounds'];
  const result=[];
  for(const field of fields)if(canon(src[field])!==canon(target[field]))result.push({field,source:src[field],target:target[field]});
  for(const field of Object.keys(src.fingerprints||{}))if(src.fingerprints[field]!==target.fingerprints?.[field])result.push({field,detail:'Fingerprint changed'});
  if(target.unavailable?.length)result.push({field:'unavailable',target:target.unavailable});
  return result;
}
function requiredLosses(changes,native=false){
  const counts=['meshes','parents','bones','rigs','shapeKeys','uvSets','activeMaterials','imageRefs','slots','skinMeshes'];
  if(native)counts.push('objects','collections','modifiers','drivers','vertices','triangles');
  return changes.filter(({field,source,target})=>{
    if(field==='unavailable')return target.length>0;
    if(field==='actions')return source.some(clip=>!target?.includes(clip));
    if(field==='uvCoverage')return source.some((v,i)=>v>(target?.[i]||0));
    if(native&&['fps','start','end','units','scale'].includes(field))return true;
    return counts.includes(field)&&source>target;
  });
}
function options(mode,o={}){
  function number(k,d,min,max){const v=Number(o[k]??d);check(Number.isFinite(v)&&v>=min&&v<=max,'Invalid '+k);return v}
  function option(k,def,choices){const v=o[k]||def;check(choices.includes(v),'Unsupported '+k);return v}
  if(mode==='Render')return {size:option('size',768,[512,768,1024]),samples:option('samples',12,[6,12,32]),angle:option('angle','Three-quarter',['Three-quarter','High','Front']),
    light:option('light','Neutral',['Neutral','Warm']),strength:number('strength',1,.2,2.5),useAsCard:o.useAsCard===true};
  if(mode==='Primitive')return {kind:option('kind','Cube',['Cube','Sphere','Cylinder','Plane']),color:'#c88e4c',rough:.45,metal:0};
  if(mode==='Effect')return {kind:option('kind','Water',['Water','Waterfall','Fire','Smoke','Mist','Rain','Snow']),count:Math.trunc(number('count',52,1,300))};
  if(mode==='Optimise')return {ratio:number('ratio',.6,.01,1)};
  if(mode==='Rig')return {hip:number('hip',.5,.1,.9),slope:number('slope',.1,0,.6),rig:option('rig','Biped',['Biped','Quadruped'])};
  if(mode==='Animation'){
    const clip=String(o.clip||'Idle');check(['Idle','Walk','Nod'].includes(clip)||clip.startsWith('Action / '),'Unknown motion');return {clip};
  }
  if(mode==='Physics')return {body:option('body','ACTIVE',['ACTIVE','PASSIVE']),shape:option('shape','BOX',['BOX','CONVEX_HULL','SPHERE','MESH','CAPSULE','CYLINDER']),mass:number('mass',1,.001,1e5),friction:number('friction',.5,0,1)};
  if(mode==='Material'){
    check(/^#[\da-f]{6}$/i.test(o.color),'Select a colour');
    return {color:o.color,rough:number('rough',.45,0,1),metal:number('metal',0,0,1),object:String(o.object||'').slice(0,256),slot:Math.trunc(number('slot',0,0,9999)),applyAll:o.applyAll===true};
  }
  check(['Preview','Inspect','Master','GLB','FBX'].includes(mode),'Unsupported studio operation');
  return {};
}
async function worker(lib,params,h){
  const {asset,rev,mode}=params,create=['Primitive','Effect'].includes(mode);
  const detail=create?null:await lib.checkSeal(asset,rev);
  const r=detail?.revision;
  if(!create){
    check(readable.has(r.ext),'No Blender reader for this file');
    check(!r.info.invalid,'Source format could not be safely inspected. Export the exact package for review.');
    if(!['Inspect','Preview'].includes(mode)){
      check(r.state!=='incomplete','Resolve missing files before conversion');
      check(!r.info.newer,'This source was saved by a newer Blender writer. Use the original and review in a compatible editor.');
    }
  }
  const request={mode,entry:r?.entry,...options(mode,params.options)};
  const task=await runTask(lib,h,request,async folder=>{
    if(detail)await lib.payload(detail,folder,h);
    if(mode==='Material'&&params.texture){
      const tex=await lib.checkSeal(params.texture.id,params.texture.rev);
      check(tex.revision.kind==='image','Choose an image revision');
      const entry=tex.members.find(t=>t.role==='entry');
      request.texture='_texture_'+id()+'.'+tex.revision.ext;
      await copyStable(lib.blobs.path(entry.hash),at(folder,request.texture),entry,h);
    }
  });
  const {out,report}=task;
  try{
    report.inputs=r?.seal||null;report.request=request;
    if(mode==='Render'){
      const file=at(out,'material.png');
      const checkImage=require('./render-check.cjs').checkRender(file,request.size);
      check(report.still?.engine==='Cycles CPU'&&report.still.side===request.size,'Unexpected Blender rendering response');
      const blob=await lib.blobs.add(file,h.dir,checkImage,h);
      const unavailable=report.info.unavailable?.length||0;
      report.visiblePixels=checkImage.visible;report.status=unavailable?'review':'rendered';
      const result={id:asset,rev,report,message:unavailable?'Still saved. '+unavailable+' missing resources need review.':'Blender material still saved. Original files kept.'};
      h.check();lib.write('worker',{mode,asset,rev},()=>{
        lib.registerOutput(rev,'render',blob,'png',report);
        lib.receipt(rev,'render',report);h.finish(result);
      });
      return result;
    }
    if(mode==='Inspect'||mode==='Preview'){
      const saved={...report};let blob;
      if(mode==='Preview'){
        const file=at(out,'preview.glb');resolveChecked(file,'file');
        const glb=await inspectAsync(file,h);
        check(glb.info.playable,'Generated preview failed validation. '+glb.issues.join(', '));
        saved.proxy=glb.info;
        blob=await lib.blobs.add(file,h.dir,stamp(file),h);
      }
      if(mode==='Inspect'){
        const src=r.info.actions||[],clips=report.info.actions||[];
        saved.clipCheck={source:src,target:clips,missing:src.filter(s=>!clips.some(c=>c===s||c.startsWith(s+'_')||c.startsWith(s+'.')))};
        saved.status=report.info.unavailable.length||saved.clipCheck.missing.length?'review':'inspected';
      }
      const result={id:asset,rev,message:mode==='Preview'?'Display preview built. Originals unchanged.':'Blender inspection finished. Review the readback under History.',report:saved};
      h.check();lib.write('worker',{mode,asset,rev},()=>{
        if(blob)lib.registerOutput(rev,'preview',blob,'glb',saved);
        lib.receipt(rev,mode.toLowerCase(),saved);h.finish(result);
      });
      return result;
    }
    const converted=['GLB','FBX'].includes(mode),filename=converted?'model.'+mode.toLowerCase():'model.blend',file=at(out,filename);
    resolveChecked(file,'file');
    {
      const second=await runTask(lib,h,{mode:'Inspect',entry:filename},async folder=>{await copyStable(file,at(folder,filename),null,h)});
      try{
        report.readback=second.report.info;report.warnings.push(...second.report.warnings);
        report.differences=differences(report.before,report.readback);
        report.comparison=report.differences.length?'reduced':'structural match';
        report.losses=requiredLosses(report.differences,!converted);
        if(report.losses.length)report.comparison='blocked';
        if(report.comparison==='blocked'){
          if(r)lib.receipt(rev,'blocked conversion',report);
          throw Error('Delivery blocked. Readback lost or changed required data in '+report.losses.map(x=>x.field).join(', ')+'. '+(r?'Review History. Original unchanged.':'No asset was created.'));
        }
      }finally{await second.cleanup()}
    }
    const plan=await lib.plan(file,{trusted:true},h);
    if(plan.info.invalid){if(r)lib.receipt(r.id,'invalid derivative',{...report,validation:plan.info.validation});throw Error('Blender output failed structural checks. Source unchanged.')}
    if(converted&&plan.info.validation?.skipped){lib.receipt(r.id,'unverified derivative',{...report,validation:plan.info.validation});throw Error('Delivery blocked. The output could not be validated.')}
    if(plan.state==='incomplete'&&!converted)throw Error('The derived master has missing dependencies. Original unchanged.');
    const aux=[];
    const proxy=at(out,'preview.glb');
    if(!converted&&!report.previewError&&fs.existsSync(proxy)){
      const checkPreview=await inspectAsync(proxy,h);
      if(checkPreview.info.playable){
        aux.push({src:proxy,rel:'_derived/preview.glb',...stamp(proxy),role:'preview'});plan.info.proxy=checkPreview.info;
      }
    }
    const compare=report.differences?.map(t=>t.field)||[];
    plan.info={...report.info,...plan.info,sourceMeasures:Object.keys(plan.info)};
    if(compare.length)plan.issues.push((converted?'Exchange':'Reopening')+' differences: '+compare.join(', ')+'. Review before delivery.');
    return await lib.commitPlan(plan,{asset:create?null:asset,base:r?.id,newId:create?id():null,folder:params.folder,name:params.name,
      label:params.label||request.kind||mode,recipe:{type:'studio',tool:'Blender '+report.blender,mode,report,generated:true},aux,
      duplicate:'separate',makeCurrent:create,acceptIncomplete:false},h);
  }finally{await task.cleanup()}
}
function processAsset(lib,params){
  const subject=['Primitive','Effect'].includes(params.mode)?params.mode:lib.asset(params.asset).name;
  return lib.schedule(params.mode,subject,h=>worker(lib,params,h));
}
module.exports={runTask,differences,requiredLosses,processAsset,readable,worker};

