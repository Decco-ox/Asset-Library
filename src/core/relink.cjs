'use strict';
// The caller supplies picker results only. The renderer receives temporary IDs, never write paths.
const {fs,path,check,at,inside,normal,logical,id,key,resolveChecked,unique,fresh,stamp,walk,copyStable,verify,digest}=require('./files.cjs');
const {ext,safeLocal}=require('./resolver.cjs');
const {inspectMember}=require('./inspect.cjs');
const {onlySource}=require('./library.cjs');
class Relink {
  constructor(lib){this.lib=lib;this.sessions=new Map()}
  get(q){
    const pending=this.sessions.get(key(q.ticket));
    check(pending&&pending.expires>Date.now(),'Relink review expired. Choose the missing files again.');
    return pending;
  }
  view(t){
    return {ticket:t.ticket,asset:t.asset,rev:t.rev,rows:t.rows.map(({candidates,...row})=>({...row,candidates:candidates.map(({token,label,bytes})=>({token,label,bytes}))}))};
  }
  async start(q){
    const lib=this.lib,d=await lib.checkSeal(q.id,q.rev),items=onlySource(d.members);
    const missing=d.edges.filter(e=>['missing','blocked'].includes(e.state));
    check(missing.length&&missing.length<=400,'Choose a package with 1–400 unresolved references. Larger sets need a complete project import.');
    const reports=new Map(),rows=[],used=new Set(items.map(m=>normal(m.rel)));
    for(const edge of missing){
      const owner=items.find(m=>m.rel===edge.from_path);
      const row={index:rows.length,from:edge.from_path,ref:edge.ref,kind:edge.kind,candidates:[]};
      try{
        check(owner&&edge.state==='missing','Absolute or out-of-package reference. Relink in the authoring app.');
        if(!reports.has(owner.rel)){
          const source=lib.blobs.path(owner.hash);
          await verify(source,owner);
          reports.set(owner.rel,await inspectMember(source,ext(owner.rel)));
        }
        const ref=reports.get(owner.rel).refs.find(r=>!r.embedded&&r.ref===edge.ref&&r.kind===edge.kind);
        check(ref,'This reference needs a complete package.');
        const raw=ref.relative??ref.ref;
        check(!ref.sequence&&!ref.folder&&!/<UDIM>|<UVTILE>|#+/i.test(raw),'Use a full package for tiles, sequences and caches.');
        const candidate=safeLocal(lib.root,at(lib.root,owner.rel),raw);
        const rel=logical(path.relative(lib.root,candidate));
        check(!used.has(normal(rel)),'A member already occupies this path. Bring a corrected package.');
        if(rows.some(r=>r.target&&normal(r.target)===normal(rel)))continue;
        unique([...items.map(m=>m.rel),rel]);row.target=rel;row.expected=ref.expected;
      }catch(e){row.issue=e.message}
      rows.push(row);
    }
    const t={ticket:id(),asset:q.id,rev:q.rev,generation:d.asset.generation,seal:d.revision.seal,expires:Date.now()+3600000,rows};
    for(const [k,v] of this.sessions)if(v.expires<Date.now())this.sessions.delete(k);
    if(this.sessions.size>=12)this.sessions.delete(this.sessions.keys().next().value);
    this.sessions.set(t.ticket,t);return this.view(t);
  }
  async locate(q){
    const t=this.get(q),lib=this.lib,manual=q.action==='file';
    const selected=resolveChecked(q.selected,manual?'file':'dir');
    check(lib.protected.every(r=>!r||(!inside(r,selected)&&(manual||!inside(selected,r)))),'Choose a source outside the app and its libraries.');
    if(!manual)check(selected!==path.parse(selected).root,'Choose a smaller source folder.');
    const candidates=manual?[{src:selected,rel:path.basename(selected),...stamp(selected)}]:await walk(selected,{limit:50000});
    const byName=new Map();
    for(const m of candidates){
      const name=normal(path.basename(m.rel));
      if(!byName.has(name))byName.set(name,[]);
      byName.get(name).push(m);
    }
    if(manual)check(Number.isInteger(q.index)&&t.rows[q.index]?.target,'Select a repairable reference');
    for(const row of t.rows){
      if(!row.target||manual&&row.index!==q.index)continue;
      let matches=manual?candidates:byName.get(normal(path.basename(row.target)))||[];
      matches=matches.filter(m=>ext(m.src)===ext(row.target)&&(row.expected==null||row.expected===m.bytes));
      if(manual)check(matches.length===1,'Choose a file with the expected extension and size');
      if(matches.length||!manual){
        row.candidates=matches.slice(0,16).map(m=>({...m,label:manual?selected:m.rel,token:id()}));
        row.more=matches.length>16;
      }
    }
    return this.view(t);
  }
  save(q){
    const lib=this.lib,t=this.get(q);
    check(Array.isArray(q.selections)&&q.selections.length>0&&q.selections.length<=t.rows.length,'Choose at least one missing file.');
    const chosen=q.selections.map(s=>{
      const row=t.rows[s.index];check(Number.isInteger(s.index)&&row?.target);
      const file=row.candidates.find(c=>c.token===s.token);check(file,'A selected match is no longer available');
      return {row,file};
    });
    unique(chosen.map(c=>c.row.target));
    return lib.schedule('Relink',lib.asset(t.asset).name,async h=>{
      const d=await lib.checkSeal(t.asset,t.rev),items=onlySource(d.members);
      check(d.asset.generation===t.generation&&d.revision.seal===t.seal,'The selected asset changed. Review it again.');
      unique([...items.map(m=>m.rel),...chosen.map(c=>c.row.target)]);
      const packageRoot=fresh(at(h.dir,'relinked'));
      const copies=new Map(items.map(m=>[m.rel,m.hash]));
      try{
        await lib.payload(d,packageRoot,h);
        h.stage('Copying approved references');
        const added=[];
        for(const {row,file} of chosen){
          h.check();resolveChecked(file.src,'file');
          const info=await copyStable(file.src,at(packageRoot,row.target),file,h);
          copies.set(row.target,info.hash);added.push({path:row.target,...info});
        }
        const plan=await lib.plan(at(packageRoot,d.revision.entry),{root:packageRoot,whole:true,trusted:true},h);
        check(plan.files.length===copies.size&&!plan.info.invalid,'Repaired files failed validation. The original is unchanged.');
        for(const m of plan.files){check(copies.has(m.rel),'Unexpected repaired member');m.hash=copies.get(m.rel)}
        for(const c of chosen)check(plan.edges.some(e=>e.state==='resolved'&&e.resolved===c.row.target&&e.from===c.row.from),'The supplied file did not resolve '+c.row.ref+'. Select a complete project package.');
        check(plan.state!=='incomplete'||q.allowPartial===true,'More dependencies are missing. Select the remaining files, import the full package or explicitly save a partial repair.');
        const result=await lib.commitPlan(plan,{asset:t.asset,base:t.rev,generation:t.generation,makeCurrent:false,label:'Relinked dependencies',
          recipe:{type:'relink',sourceSeal:t.seal,added},acceptIncomplete:q.allowPartial===true,duplicate:'separate'},h);
        this.sessions.delete(t.ticket);return result;
      }finally{
        // Remove only the temporary members just verified in this job. Unexpected data
        // is left for ordinary job quarantine. No recursive deletion or user paths.
        try{
          const dirs=new Set();
          for(const [rel,hash] of copies){
            const dst=at(packageRoot,rel);
            if(!fs.existsSync(dst)||fs.lstatSync(dst).isSymbolicLink())continue;
            if((await digest(resolveChecked(dst,'file'))).hash!==hash)continue;
            fs.unlinkSync(dst);
            for(let dir=path.dirname(dst);dir!==packageRoot&&inside(packageRoot,dir);dir=path.dirname(dir))dirs.add(dir);
          }
          for(const dir of [...dirs].sort((a,b)=>b.length-a.length))if(!fs.readdirSync(dir).length)fs.rmdirSync(dir);
          if(!fs.readdirSync(packageRoot).length)fs.rmdirSync(packageRoot);
        }catch{}
      }
    });
  }
  command(q){
    if(q.action==='start')return this.start(q);
    if(q.action==='folder'||q.action==='file')return this.locate(q);
    if(q.action==='save')return this.save(q);
    if(q.action==='cancel')return this.sessions.delete(key(q.ticket));
    throw Error('Unknown relink action');
  }
}
module.exports={Relink};

