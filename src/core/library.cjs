'use strict';
const {Catalog,parsed,text}=require('./catalog.cjs');
const {fs,f,path,id,hash,canon,check,clock,key,name,logical,cleanName,inside,local,normal,resolveChecked,at,unique,mkdir,fresh,writeNew,stamp,digest,verify,enough,copyStable,walk,outside,publishTree}=require('./files.cjs');
const {ext,kind,discover,recheck,candidates,webImages}=require('./resolver.cjs');
const {inspectAsync}=require('./inspect.cjs');
const packageRoles=new Set(['entry','dependency','companion']);
const onlySource=items=>items.filter(x=>packageRoles.has(x.role));
const byPath=(a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0;
const readable=(obj)=>({rel:obj.rel,role:obj.role,bytes:obj.bytes,hash:obj.hash});
const packageIdentity=(entry,members)=>hash(canon({entry,version:1,files:onlySource(members).sort(byPath).map(({rel,bytes,hash})=>({rel,bytes,hash}))}));
const docOf=(entry,members,edges,state)=>({schema:1,entry,state,members:[...members].sort(byPath).map(readable),dependencies:edges.map(e=>({from:e.from,ref:e.ref,kind:e.kind,state:e.state,resolved:e.resolved||null})).sort((a,b)=>canon(a)<canon(b)?-1:canon(a)>canon(b)?1:0)});
const errMsg=e=>String(e?.message||e).slice(0,2000);
class Library extends Catalog{
  constructor(root,opts={}){
    super(root,opts);this.opts=opts;this.active=null;this.scratch=new Map();
    this.background=new Map();
  }
  schedule(op,subject,fn,requestId){
    this.writable();
    const job=requestId?key(requestId):id();
    const existing=this.one('SELECT * FROM jobs WHERE id=?',job);
    if(existing){
      check(existing.op===op&&existing.subject===subject,'This request ID was used for another operation');
      if(existing.state==='done')return Promise.resolve(parsed(existing.result));
      if(this.currentJobs.has(job))return this.currentJobs.get(job).result;
    }
    const controller=new AbortController(),signal=controller.signal;
    const entry={op,subject,id:job,controller,progress:0,total:0,stage:'Waiting'};
    this.currentJobs.set(job,entry);
    const notify=()=>this.opts.progress?.({id:job,op,subject,stage:entry.stage,progress:entry.progress,total:entry.total});
    const stage=(label,total=0)=>{entry.stage=label;entry.total=total;entry.progress=0;notify()};
    let last=0;
    const tick=n=>{entry.progress+=n;if(Date.now()-last>130){last=Date.now();notify()}};
    const hooks={signal,stage,tick,job,check:()=>signal.throwIfAborted()};
    entry.result=this.queue.then(async()=>{
      let dir;
      this.active=entry;
      const finish=(result)=>{
        this.run("UPDATE jobs SET end=?,state='done',message=?,result=? WHERE id=?",clock(),String(result?.message||'Completed').slice(0,1000),JSON.stringify(result||{}),job);
        entry.committed=true;
      };
      try{
        this.run(`INSERT INTO jobs(id,op,subject,start,state) VALUES(?,?,?,?,'running')
            ON CONFLICT(id) DO UPDATE SET state='running',start=excluded.start,end=NULL,message=NULL,result=NULL`,job,op,subject,clock());
        signal.throwIfAborted();
        dir=fresh(at(this.root,'Staging/'+id()));
        const value=await fn({...hooks,dir,finish});
        if(!entry.committed)finish(value);
        return value;
      }catch(e){
        const current=this.one('SELECT state FROM jobs WHERE id=?',job);
        if(current?.state!=='done')this.run('UPDATE jobs SET end=?,state=?,message=?,result=? WHERE id=?',clock(),signal.aborted?'cancelled':'failed',errMsg(e),e.report?JSON.stringify(e.report):null,job);
        throw e;
      }finally{
        if(dir && fs.existsSync(dir)){
          try{
            const entries=fs.readdirSync(dir);
            if(entries.length===0)fs.rmdirSync(dir);
            else if(entries.every(t=>/^[a-f0-9-]{36}\.tmp$/.test(t))){
              for(const t of entries)fs.unlinkSync(at(dir,t));fs.rmdirSync(dir);
            }else fs.renameSync(dir,path.join(mkdir(path.join(this.root,'Quarantine')),path.basename(dir)));
          }catch{}
        }
        this.active=null;this.currentJobs.delete(job);
        this.opts.progress?.({id:job,op,finished:true,subject});
      }
    });
    this.queue=entry.result.catch(()=>{});notify();return entry.result;
  }
  cancel(job){
    const item=this.currentJobs.get(job);if(!item||item.committed)return false;
    item.controller.abort(new Error('Cancelled by user'));return true;
  }
  async review(paths,options={}){
    const found=await candidates(paths,options.mode,options);
    return found;
  }
  async plan(src,options={},hooks={}){
    return discover(src,{root:options.root,whole:options.whole,protected:options.trusted ? [] : this.protected},hooks);
  }
  async previewPlan(src,options={},hooks={}){
    const p=await this.plan(src,options,hooks);
    hooks.stage?.('Checking for duplicates',p.bytes);
    const values=[];
    for(const m of p.files)values.push({...m,...await digest(m.src,hooks)});
    await recheck(p,hooks);
    const fingerprint=packageIdentity(p.entry,values);
    const duplicates=this.duplicates(fingerprint);
    return {plan:p,fingerprint,duplicates};
  }
  duplicates(fingerprint){
    return this.many(`SELECT a.name,a.id,a.archive,a.current,a.generation,v.id AS revision,v.seq FROM revisions v JOIN assets a ON v.asset=a.id WHERE v.source=? ORDER BY a.archive,a.ordinal,v.seq DESC`,fingerprint);
  }
  async stageFiles(items,hooks){
    unique(items.map(t=>t.rel));
    const total=items.reduce((n,i)=>n+i.bytes,0);
    hooks.check();enough(hooks.dir,total);
    hooks.stage('Copying and verifying',total);
    const members=[];
    for(const m of items){
      hooks.check();
      const blob=await this.blobs.add(m.src,hooks.dir,m,hooks);
      members.push({rel:m.rel,role:m.role,...blob,origin:m.origin||null});
    }
    return members;
  }
  async stageRevision(plan,hooks,aux=[]){
    const all=[...plan.files,...aux],members=await this.stageFiles(all,hooks);
    await recheck(plan,hooks);
    const {entry,state,edges,issues}=plan;
    const seal=await this.blobs.manifest(docOf(entry,members,edges,state),hooks.dir);
    this.opts.fault?.('afterPublish',hooks.job);
    return {entry,state,edges,issues,info:plan.info,members,seal,source:packageIdentity(entry,members)};
  }
  addRevision(pk,opts){
    const {entry,state,edges,issues,info,members,seal,source}=pk;
    const v=key(opts.rev||id()),newAsset=!opts.asset,a=key(opts.asset||opts.newId||id());
    const now=opts.date||clock(),when=clock();
    const prior=newAsset?null:this.asset(a);
    if(prior&&opts.generation!=null)check(prior.generation===opts.generation,'The asset changed. Review the selected revision again.');
    const seq=opts.seq||this.one('SELECT coalesce(max(seq),0)+1 AS n FROM revisions WHERE asset=?',a).n;
    const base=opts.base||prior?.current||null;
    if(base&&!opts.legacy)this.revision(a,base);
    if(newAsset){
      const data=opts.metadata||{};
      this.run('INSERT INTO assets(id,name,folder,current,archive,star,notes,tags,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)',
        a,name(opts.name||path.parse(entry).name),this.folder(opts.folder),v,+!!data.archive,+!!data.star,data.notes??'',data.tags??'',now,now);
    }
    for(const obj of [...members,seal])this.record(obj);
    const size=onlySource(members).reduce((s,o)=>s+o.bytes,0);
    const recipe={...opts.recipe,issues};
    this.run('INSERT INTO revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      v,a,seq,base,now,name(opts.label||'Original'),entry,ext(entry),kind(entry),seal.hash,opts.oldHash||null,source,size,state,JSON.stringify(info),JSON.stringify(recipe));
    for(const m of members)this.run('INSERT INTO members VALUES(?,?,?,?,?)',v,m.rel,m.hash,m.role,m.origin);
    for(const e of edges)this.run('INSERT INTO edges VALUES(?,?,?,?,?,?,?)',v,e.from,e.ref,e.kind,e.state,e.resolved||null,e.detail||null);
    const makeCurrent=newAsset||opts.legacy||opts.makeCurrent===true||opts.makeCurrent!==false&&prior.current===base;
    if(!newAsset)this.run('UPDATE assets SET current=?,generation=generation+1,updated=? WHERE id=?',makeCurrent?v:prior.current,opts.legacy?now:when,a);
    if(!opts.legacy)this.index(a);
    return {id:a,rev:v,seq,state,issues,source,branch:!makeCurrent,message:makeCurrent?'Revision '+seq+' stored':'Revision '+seq+' stored as a branch. Current version unchanged.'};
  }
  ingest(src,opts={}){
    return this.schedule('Import',path.basename(src),async hooks=>{
      hooks.stage('Discovering files');
      const p=opts.plan||await this.plan(src,opts,hooks);
      return this.commitPlan(p,opts,hooks);
    },opts.job);
  }
  async commitPlan(p,opts,hooks) {
    if(!opts.acceptIncomplete)check(p.state!=='incomplete','Some dependencies are missing. Review the package or explicitly choose to store it incomplete.');
    const pk=await this.stageRevision(p,hooks,opts.aux||[]);
    if(opts.expected)check(pk.source===opts.expected,'The package changed after review. Inspect it again before importing.');
    hooks.check();
    if(opts.checkout){
      const last=this.one("SELECT captured FROM work WHERE id=? AND rev=?",opts.checkout,opts.base);
      check(last,'Working copy record changed');
      const parent=this.revision(opts.asset,last.captured||opts.base);
      check(pk.source!==parent.source,'No saved changes found. Save in your editor first, then choose the edited file.');
    }
    const dups=this.duplicates(pk.source);
    if(dups.length&&!opts.asset&&opts.duplicate!=='separate'){
      if(opts.duplicate==='reuse'){
        const chosen=dups.find(d=>!d.archive);check(chosen,'This match is archived. Restore it explicitly or keep a separate record.');
        return {id:chosen.id,rev:chosen.revision,reused:true,message:'Existing revision selected. Nothing was changed.'};
      }
      return {duplicates:dups,message:'Identical files found. No records changed.'};
    }
    const log={job:hooks.job,source:pk.source};
    return this.write('ingest',log,()=>{
      const val=this.addRevision(pk,opts);
      if(opts.publication)this.run("INSERT INTO work VALUES(?,?,'copy',?,?,NULL)",key(opts.publication),val.rev,pk.entry,clock());
      if(opts.checkout)this.run('UPDATE work SET captured=? WHERE id=?',val.rev,opts.checkout);
      Object.assign(log,{id:val.id,rev:val.rev});
      hooks.finish(val);return val;
    });
  }
  registerOutput(rev,role,blob,type,report={}){
    const uid=id();
    this.record(blob);
    this.run('INSERT INTO representations VALUES(?,?,?,?,?,?,?)',uid,rev,role,blob.hash,type,JSON.stringify(report),clock());
    return uid;
  }
  receipt(rev,role,report){
    const k=id();
    this.run('INSERT INTO receipts VALUES(?,?,?,?,?)',k,rev,clock(),role,JSON.stringify(report));return k;
  }
  async checkSeal(asset,v){
    const detail=this.detail(asset,v),r=detail.revision;
    const bytes=Buffer.from(canon(docOf(r.entry,detail.members,detail.edges.map(e=>({...e,from:e.from_path})),r.state)));
    check(r.seal===hash(bytes),'Revision index differs from its sealed manifest');
    await verify(this.blobs.path(r.seal),{hash:r.seal,bytes:bytes.length});
    return detail;
  }
  async checkBlob(m,hooks={}) {
    try{
      await verify(this.blobs.path(m.hash),m,hooks);
      this.run('UPDATE blobs SET verified=?,problem=NULL WHERE hash=?',clock(),m.hash);
    }catch(e){
      if(!hooks.signal?.aborted)this.run('UPDATE blobs SET problem=? WHERE hash=?',errMsg(e),m.hash);
      throw e;
    }
  }
  audit(asset=null,rev=null){
    return this.schedule('Verify',asset?this.asset(asset).name:'Entire library',async h=>{
      const items=asset?[this.revision(asset,rev)]:this.many('SELECT id,asset FROM revisions');
      const failures=[],seen=new Map();
      for(const r of items)try{
        h.check();const details=await this.checkSeal(r.asset,r.id);
        for(const m of [...details.members,...details.outputs])seen.set(m.hash,m);
      }catch(e){h.check();failures.push({id:r.id,issue:errMsg(e)})}
      if(!asset)for(const b of this.many('SELECT * FROM blobs'))seen.set(b.hash,b);
      h.stage('Verifying file hashes',Array.from(seen.values()).reduce((s,t)=>s+t.bytes,0));
      for(const b of seen.values())try{h.check();await this.checkBlob(b,h)}catch(e){h.check();failures.push({hash:b.hash,issue:errMsg(e)})}
      const extra=[];let unreferenced=0;
      if(!asset){
        for(const row of await walk(this.blobs.base,{limit:5000000,signal:h.signal})){
          const sha=row.rel.replace('/','');if(seen.has(sha))continue;
          if(extra.length<80)extra.push(row.rel);unreferenced++;
        }
      }
      const report={revisions:items.length,files:seen.size,unreferenced,retained:extra,failures:failures.slice(0,200),count:failures.length,date:clock(),message:failures.length?failures.length+' issues found. Review verification.':items.length+(items.length===1?' revision':' revisions')+' verified. No file mismatches.'};
      if(unreferenced)report.message+=' '+unreferenced+' unreferenced files retained for review.';
      if(asset)this.receipt(rev,'verification',report);
      if(failures.length){const err=Error(report.message+' '+failures[0].issue);err.report=report;throw err}
      return report;
    });
  }
  async payload(detail,dst,h,options={}){
    const members=options.custom||onlySource(detail.members);
    unique(members.map(m=>m.rel));
    const total=members.reduce((n,m)=>n+m.bytes,0);
    enough(dst,total);h.stage('Rebuilding verified files',total);
    for(const m of members){
      h.check();const dest=at(dst,m.rel);
      try{await copyStable(this.blobs.path(m.hash),dest,m,h)}
      catch(e){if(!h.signal.aborted)await this.checkBlob(m,{signal:h.signal});throw e}
    }
    const listed=await walk(dst);
    check(canon(listed.map(t=>t.rel))===canon([...members].sort(byPath).map(t=>t.rel)),'Unexpected files in package');
    for(const m of members)await verify(at(dst,m.rel),m,{signal:h.signal});
    return members.map(readable);
  }
  exportPackage(asset,rev,destination,opts={}){
    const r=this.revision(asset,rev),a=this.asset(asset);
    return this.schedule('Export',a.name+' · r'+r.seq,async h=>{
      const detail=await this.checkSeal(asset,rev);
      const dest=outside(destination,this.protected);
      if(r.state==='incomplete')check(opts.acceptIncomplete,'Package is incomplete. Confirm export of captured members only.');
      const folder=opts.folder||cleanName(a.name)+' - r'+r.seq+' - '+id().slice(0,6);
      check(logical(folder).indexOf('/')===-1,'Choose a single new folder name');
      const built=await publishTree(dest,folder,async tmp=>{
        const members=await this.payload(detail,fresh(path.join(tmp,'Files')),h);
        const report={schema:1,library:this.uuid,asset,revision:rev,seal:r.seal,entry:r.entry,role:'exact package',date:clock(),files:members,dependencyState:r.state,issues:r.recipe.issues,dependencies:detail.edges,hostResult:'unverified'};
        writeNew(path.join(tmp,'Receipt.json'),JSON.stringify(report,null,2));return {report};
      },h);
      for(const m of built.report.files)await verify(at(path.join(built.dir,'Files'),m.rel),m);
      this.receipt(rev,'export',{...built.report,folder:built.dir});
      return {dir:built.dir,file:at(path.join(built.dir,'Files'),r.entry),message:'Verified '+built.report.files.length+' exported file(s). '+(r.state==='incomplete'?'Some dependencies were not captured.':'')};
    },opts.job);
  }
  async materialise(asset,rev,role,h,{resume=false}={}){
    const d=await this.checkSeal(asset,rev),r=d.revision;
    const root=at(this.root,role==='pin'?'Pins':role==='transfer'?'Transfers':'Working');
    if(resume&&role==='edit'){
      const saved=d.work.find(w=>w.role===role&&!w.captured);
      if(saved){
        const dir=at(root,key(saved.id)),file=at(dir,saved.entry);
        resolveChecked(file,'file');return {dir,file,work:saved.id,resumed:true};
      }
    }
    const token=id();
    const {dir}=await publishTree(root,token,async tmp=>{
      await this.payload(d,tmp,h);return {};
    },h);
    if(role==='pin')for(const m of onlySource(d.members))await f.chmod(at(dir,m.rel),0o444);
    this.run('INSERT INTO work VALUES(?,?,?,?,?,NULL)',token,rev,role,r.entry,clock());
    return {dir,file:at(dir,r.entry),work:token,resumed:false};
  }
  checkout(asset,rev,role='edit'){
    check(['edit','copy','pin','transfer'].includes(role),'Unknown working copy role');
    return this.schedule('Working copy',this.asset(asset).name,h=>this.materialise(asset,rev,role,h,{resume:role==='edit'}));
  }
  async workEntries(asset,rev,work){
    const v=this.revision(asset,rev);
    const record=this.one("SELECT * FROM work WHERE id=? AND rev=? AND role IN ('edit','copy')",key(work),v.id);
    check(record,'Choose an existing working copy');
    const root=at(this.root,'Working/'+record.id);
    const seen=await walk(root);
    const choices=seen.filter(t=>t.rel===record.entry||kind(t.rel)==='model'||!this.one('SELECT 1 FROM members WHERE rev=? AND rel=?',v.id,t.rel)).filter(t=>!(/\.(blend\d+|tmp|bak)$/i.test(t.rel))).map(t=>t.rel);
    check(choices.length,'No saved entry file is available in this copy');
    const proposed=choices.find(p=>p==='Edited.blend'||p.endsWith('/Edited.blend'))||(choices.includes(record.entry)?record.entry:choices[0]);
    return {choices,proposed};
  }
  capture(asset,rev,work,label='Captured edit',entry=''){
    const r=this.revision(asset,rev);
    const record=this.one("SELECT * FROM work WHERE id=? AND rev=? AND role IN ('edit','copy')",key(work),r.id);
    check(record,'No matching editable copy');
    const root=at(this.root,'Working/'+work),src=at(root,entry||record.entry);
    return this.schedule('Capture edits',this.asset(asset).name,async h=>{
      const plan=await this.plan(src,{root,trusted:true},h);
      check(!plan.info.invalid,'Cannot read the saved file. Let the editor finish saving, then try again.');
      const old=onlySource(this.members(rev));
      for(const m of old){
        if(m.rel===r.entry || plan.files.find(i=>i.rel===m.rel))continue;
        const src=at(root,m.rel);
        check(fs.existsSync(src),'Working copy is missing a captured member: '+m.rel);
        plan.files.push({src,rel:m.rel,role:'companion',...stamp(src)});
      }
      return this.commitPlan(plan,{asset,base:rev,checkout:work,label,recipe:{type:'checkout',parent:r.seal}},h);
    });
  }
}
module.exports={Library,onlySource,packageIdentity,docOf,errMsg};

