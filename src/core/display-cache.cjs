'use strict';
// Rebuildable display data is separate from the original member store and the backup set.
const {fs,path,hash,id,check,mkdir,resolveChecked,writeNew,at,walk}=require('./files.cjs');
const prefix='data:image/webp;base64,';
function webp(data){
  check(data.length>=30&&data.length<=135000&&data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP'&&data.readUInt32LE(4)+8===data.length,'Invalid card file');
  const kind=data.toString('ascii',12,16);
  const width=kind==='VP8X'?1+data.readUIntLE(24,3):kind==='VP8 '?data.readUInt16LE(26)&16383:0;
  const height=kind==='VP8X'?1+data.readUIntLE(27,3):kind==='VP8 '?data.readUInt16LE(28)&16383:0;
  check(width===336&&height===280,'Invalid card dimensions');return data;
}
class DisplayCache {
  constructor(lib,profile){
    this.lib=lib;this.root=mkdir(path.join(profile,'Display Cache',hash(lib.uuid+'|'+lib.root.toLowerCase()).slice(0,32)));
  }
  file(q){
    const l=this.lib,rev=l.revision(q.id,q.rev);
    if(rev.ext!=='blend')return null;
    const members=l.members(q.rev),out=l.outputs(q.rev),items=[...out,...members];
    const proxy=items.find(m=>m.role==='preview'),entry=members.find(m=>m.role==='entry');
    if(!proxy||proxy.problem||!entry||entry.problem||items.some(m=>m.role==='display')||out.find(m=>m.role==='render')?.report.request?.useAsCard)return null;
    if(q.previewHash&&q.previewHash!==proxy.hash)return null;
    return at(this.root,hash(['swatches-2',rev.id,entry.hash,proxy.hash,proxy.id||'',proxy.created||''].join('/'))+'.card');
  }
  save(q){
    check(typeof q.data==='string'&&q.data.startsWith(prefix)&&q.data.length<=180000&&/^[a-f0-9]{64}$/.test(q.previewHash),'Invalid card');
    const file=this.file(q);if(!file)return false;
    const data=webp(Buffer.from(q.data.slice(prefix.length),'base64'));
    if(this.read(q))return true;
    const tmp=at(this.root,id()+'.part');
    writeNew(tmp,Buffer.concat([Buffer.from(hash(data),'hex'),data]));resolveChecked(file,'file',true);fs.renameSync(tmp,file);return true;
  }
  read(q){
    try{
      const file=this.file(q);if(!file||!fs.existsSync(file))return null;
      resolveChecked(file,'file');check(fs.statSync(file).size<=135032);
      const raw=fs.readFileSync(file),data=webp(raw.subarray(32));
      check(hash(data)===raw.toString('hex',0,32));
      return {cached:data,type:'webp',hash:hash(data),length:data.length};
    }catch{return null}
  }
  async measure(clear=false){
    const dir=resolveChecked(this.root,'dir');let count=0,bytes=0;
    for(const entry of await fs.promises.readdir(dir,{withFileTypes:true})){
      if(!entry.isFile()||!/^([a-f0-9]{64}\.card|[a-f0-9-]{36}\.part)$/.test(entry.name))continue;
      const file=resolveChecked(at(dir,entry.name),'file'),stat=fs.statSync(file);
      if(stat.nlink!==1||stat.size>135032)continue;
      if(clear)fs.unlinkSync(file);
      count++;bytes+=stat.size;
    }
    return {count,bytes};
  }
}
async function storage(lib,cache){
  const totals=lib.one(`WITH records AS (
    SELECT hash,role FROM members UNION ALL SELECT hash,role FROM representations
    UNION ALL SELECT seal,'manifest' FROM revisions UNION ALL SELECT hash,'evidence' FROM legacy
  ), grouped AS (SELECT hash,count(*) AS copies,
    max(role IN ('entry','dependency','companion')) AS source,
    max(role IN ('thumb','preview','display','prior-thumb','render')) AS display FROM records GROUP BY hash)
    SELECT coalesce(sum(b.bytes),0) AS stored,count(*) AS files,
    coalesce(sum(CASE WHEN g.source=1 THEN b.bytes ELSE 0 END),0) AS originals,
    coalesce(sum(CASE WHEN g.display=1 AND g.source=0 THEN b.bytes ELSE 0 END),0) AS previews,
    coalesce(sum(max(0,coalesce(g.copies,1)-1)*b.bytes),0) AS savings,
    coalesce(sum(max(0,coalesce(g.copies,1)-1)),0) AS reused FROM blobs b LEFT JOIN grouped g ON g.hash=b.hash`);
  const directories={};
  for(const d of ['Working','Pins','Quarantine','Transfers','Staging']){
    const files=await walk(path.join(lib.root,d),{limit:5000000});
    directories[d]={bytes:files.reduce((sum,m)=>sum+m.bytes,0),files:files.length};
  }
  const drive=fs.statfsSync(lib.root);
  return {...totals,directories,free:drive.bavail*drive.bsize,capacity:drive.blocks*drive.bsize,
    db:fs.statSync(path.join(lib.root,'catalog.sqlite')).size,cache:await cache.measure()};
}
module.exports={DisplayCache,storage};

