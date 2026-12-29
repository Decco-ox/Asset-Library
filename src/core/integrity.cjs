'use strict';
// Long scans run against a separate read-only connection, never the browsing connection.
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const {DatabaseSync}=require('node:sqlite');
const {check,resolveChecked}=require('./files.cjs');
function inspectDatabase(db){
  check(db.prepare('PRAGMA quick_check(1)').get().quick_check==='ok','Catalogue integrity check failed. Restore to another location.');
  check(!db.prepare('PRAGMA foreign_key_check').get(),'Broken catalogue references. Use recovery.');
  check(!db.prepare('SELECT a.id FROM assets a LEFT JOIN revisions v ON a.current=v.id AND v.asset=a.id WHERE v.id IS NULL LIMIT 1').get(),'Broken current revision');
}
function inBackground(file,uuid,generation){
  const worker=new Worker(__filename,{workerData:{al2Integrity:true,file,uuid,generation}});
  const ready=new Promise((resolve,reject)=>{
    worker.once('message',r=>r.ok?resolve():reject(Error(r.message)));
    worker.once('error',reject);
    worker.once('exit',()=>reject(Error('Catalogue verification did not complete. Reopen the library.')));
  });
  return {worker,ready};
}
if(!isMainThread&&workerData?.al2Integrity){
  let db;
  try{
    db=new DatabaseSync(resolveChecked(workerData.file,'file'),{readOnly:true,allowExtension:false,enableDoubleQuotedStringLiterals:false});
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=2000; PRAGMA cache_size=-65536; BEGIN;');
    const m=db.prepare('SELECT id,generation FROM meta').get();
    check(m.id===workerData.uuid&&m.generation===workerData.generation,'Catalogue changed before verification');
    inspectDatabase(db);
    db.close();db=null;parentPort.postMessage({ok:true});
  }catch(e){try{db?.close()}catch{}parentPort.postMessage({ok:false,message:e.message})}
}
module.exports={inspectDatabase,inBackground};

