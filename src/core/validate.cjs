'use strict';
// The validator receives approved paths only and never resolves arbitrary URIs.
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const {fs,path,check,resolveChecked,stamp}=require('./files.cjs');
const cap=256*1024*1024;
async function validate({entry,resources}){
  const engine=require('../vendor/gltf-validator/index.js');
  const version=engine.version();
  let left=cap;
  const read=file=>{
    const mark=stamp(resolveChecked(file,'file'));
    check(mark.bytes<=left,'Validator memory budget reached');left-=mark.bytes;
    const b=fs.readFileSync(file);
    check(stamp(file).mark===mark.mark,'Validation source changed');
    // The Dart reader can address the whole underlying ArrayBuffer. Never pass a pooled Node slab.
    return b.byteOffset||b.buffer.byteLength!==b.byteLength?Uint8Array.from(b):new Uint8Array(b.buffer);
  };
  const files=new Map(resources);
  const input=read(entry);
  const r=await engine.validateBytes(input,{uri:path.basename(entry),maxIssues:512,writeTimestamp:false,externalResourceFunction:async uri=>{
      const target=files.get(uri)||files.get(decodeURIComponent(uri));
      check(target,'External resource was not supplied in this package');return read(target);
    }});
  const i=r.issues;
  return {engine:'Khronos glTF Validator',version,errors:i.numErrors,warnings:i.numWarnings,infos:i.numInfos,hints:i.numHints,
    truncated:i.truncated,messages:i.messages.slice(0,90).map(v=>({level:v.severity,code:v.code,at:v.pointer,message:String(v.message).slice(0,500)}))};
}
async function checkGLTF(entry,files=[],edges=[],h={}){
  const signal=h.signal;signal?.throwIfAborted();
  const labels=new Map(files.map(v=>[v.rel,v.src])),resources=[];
  for(const e of edges){
    if(e.state!=='resolved'||!labels.has(e.resolved))continue;
    resources.push([e.ref,labels.get(e.resolved)]);
    try{resources.push([decodeURIComponent(e.ref),labels.get(e.resolved)])}catch{}
  }
  if(stamp(entry).bytes>cap)return {skipped:'The file exceeds the validation memory budget.'};
  return new Promise((resolve,reject)=>{
    const task=new Worker(__filename,{workerData:{entry,resources},resourceLimits:{maxOldGenerationSizeMb:360,maxYoungGenerationSizeMb:32}});
    let done=false;
    const finish=(result,err)=>{
      if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if(err)reject(err);else resolve(result);
    };
    const abort=()=>{task.terminate();finish(null,Error('Validation cancelled'))};
    const timer=setTimeout(()=>{task.terminate();finish({skipped:'glTF validation timed out.'})},60000);
    signal?.addEventListener('abort',abort,{once:true});
    task.once('message',r=>finish(r));task.once('error',e=>finish({skipped:e.message}));
    task.once('exit',()=>finish({skipped:'Validator closed without a result'}));
  });
}
if(!isMainThread&&workerData?.entry)validate(workerData).then(r=>parentPort.postMessage(r),e=>parentPort.postMessage({skipped:String(e.message).slice(0,400)}));
module.exports={checkGLTF};

