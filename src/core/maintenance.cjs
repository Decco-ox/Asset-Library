'use strict';
const {DatabaseSync}=require('node:sqlite');
const {mountInfo,checkHead,saveHead}=require('./catalog.cjs');
const {fs,f,path,id,hash,canon,check,clock,key,logical,inside,resolveChecked,at,unique,mkdir,fresh,writeNew,stamp,digest,verify,enough,copyStable,walk,outside,publishTree}=require('./files.cjs');
const {inspectAsync}=require('./inspect.cjs');
const {createHash}=require('node:crypto');
function oldRole(s,version){
  if(s===logical(version.file))return 'entry';
  if(s.startsWith('source/'))return 'companion';
  if(s==='display.glb')return 'display';
  if(s==='thumb.png')return 'thumb';
  if(s==='thumb-before-display.png')return 'prior-thumb';
  if(version.preview&&s===logical(version.preview))return 'preview';
  if(version.master&&s===logical(version.master))return 'master';
  return 'evidence';
}
async function legacyHash(v,base,files){
  if(!v.hash)return;
  const h=createHash('sha256');
  const root=at(base,'source');
  const included=files.filter(i=>i.origin.startsWith('source/'));
  included.sort((a,b)=>a.role==='entry'?-1:b.role==='entry'?1:0);
  for(const m of included){
    h.update(JSON.stringify([path.relative(root,m.src),m.bytes]));
    for await(const chunk of fs.createReadStream(m.src))h.update(chunk);
  }
  check(h.digest('hex')===v.hash,'Legacy checksum mismatch: '+v.file);
}
async function migrate(lib,snapshot){
  const source=resolveChecked(snapshot,'dir');
  check(!inside(lib.root,source)&&!inside(source,lib.root),'Snapshot must be separate from the destination');
  const manifest=JSON.parse(fs.readFileSync(resolveChecked(path.join(source,'library-files.json'),'file'),'utf8'));
  const tree=resolveChecked(path.join(source,'Library'),'dir');
  const catalogPath=resolveChecked(path.join(tree,'catalog.json'),'file');
  const raw=fs.readFileSync(catalogPath);
  const legacy=JSON.parse(raw),identity=hash(raw);
  check(legacy.schema===1&&Array.isArray(legacy.folders)&&Array.isArray(legacy.assets),'Expected a verified version 1 snapshot');
  check(manifest['catalog.json'][1]===identity,'Snapshot catalogue failed verification');
  const old=lib.one("SELECT hash FROM legacy WHERE rel='catalog.json'");
  if(old){
    check(old.hash===identity,'A different legacy snapshot is already present');
    return {created:0,message:'This snapshot is already present. Existing revisions were left alone.'};
  }
  check(!lib.one('SELECT 1 FROM assets LIMIT 1')&&!lib.one('SELECT 1 FROM folders LIMIT 1'),'Use a newly created empty migration destination');
  return lib.schedule('Migrate','Version 1 snapshot',async h=>{
    const all=await walk(tree),revisions=[],byRev=new Map(),extra=[];
    check(Object.keys(manifest).length===all.length,'Snapshot file list changed');
    for(const m of all){
      const logged=manifest[m.rel];
      check(logged&&logged[0]===m.bytes,'Snapshot member mismatch: '+m.rel);m.hash=logged[1];
      if(m.rel.startsWith('Objects/')){
        const v=key(m.rel.split('/')[1]);if(!byRev.has(v))byRev.set(v,[]);
        byRev.get(v).push(m);
      }else extra.push({...m,role:'evidence'});
    }
    enough(h.dir,all.reduce((n,m)=>n+m.bytes,0));
    const ids=new Set();let count=0;
    for(const a of legacy.assets){
      check(a.versions.some(v=>v.id===a.current),'Missing active revision');
      for(const v of a.versions){
        h.check();const rid=key(v.id);
        check(!ids.has(rid)&&byRev.has(rid),'Missing or duplicate revision '+rid);ids.add(rid);
        check(!v.base||a.versions.some(i=>i.id===v.base),'Unknown revision parent');
        const root=at(tree,'Objects/'+rid),list=byRev.get(rid);
        const entry=at(root,v.file);
        const src=logical(v.file).startsWith('source/')?at(root,'source'):root;
        const plan=await lib.plan(entry,{root:src,trusted:true},h);
        const scanned=new Map(plan.files.map(t=>[t.rel,t.role]));
        const primary=[],aux=[];
        for(const file of list){
          const original=logical(path.relative(root,file.src)),role=oldRole(original,v);
          const rel=original.startsWith('source/')?original.slice(7):role==='entry'?original:'_legacy/'+original;
          const item={...file,origin:original,rel,role:scanned.get(rel)||role};
          if(['entry','dependency','companion'].includes(item.role))primary.push(item);else aux.push(item);
        }
        check(primary.find(m=>m.role==='entry')?.bytes===v.size,'Legacy entry size changed');
        await legacyHash(v,root,primary);
        plan.files=primary;
        const legacyStats=v.info||{};
        plan.info={...legacyStats,...plan.info,legacyStats,sourceMeasures:Object.keys(plan.info)};
        if(v.warning)plan.issues.push(String(v.warning).slice(0,1000));
        const log=aux.find(m=>m.origin==='process.log');
        if(log&&log.bytes<2000000){
          const warnings=[...new Set(fs.readFileSync(log.src,'utf8').split(/\r?\n/).filter(t=>/warn|error|omitted|not supported/i.test(t)).map(t=>t.trim().slice(0,256)))];
          plan.info.workerWarnings=warnings.slice(0,12);
        }
        const display=aux.find(m=>m.role==='display')||aux.find(m=>m.role==='preview');
        if(display){
          const pre=await inspectAsync(display.src,h);
          plan.info.proxy={...pre.info,materialList:pre.info.materialList?.slice(0,200),issues:pre.issues,role:display.role};
          const sourceClips=plan.info.actions||[],proxyClips=pre.info.actions||[];
          if(sourceClips.length && sourceClips.some(k=>!proxyClips.includes(k)))plan.issues.push('Display differs from source clips. Use the selected source for animation.');
        }
        const pk=await lib.stageRevision(plan,h,aux);
        revisions.push({pk,a,v,index:a.versions.indexOf(v)});
        h.stage('Verified '+(++count)+' of '+byRev.size+' revisions');
        if(count%8===0)lib.opts.log?.('Captured '+count+' / '+byRev.size);
      }
    }
    for(const [rid,entries] of byRev)if(!ids.has(rid))extra.push(...entries.map(m=>({...m,role:'evidence'})));
    const evidence=await lib.stageFiles(extra,h);
    const after=await walk(tree);
    check(after.length===all.length&&after.every((m,i)=>m.rel===all[i].rel&&m.mark===all[i].mark),'The legacy snapshot changed while being read');
    check(revisions.reduce((n,r)=>n+r.pk.members.length,0)+evidence.length===all.length,'Incomplete migration');
    h.check();const summary={snapshot:identity,created:legacy.assets.length,archived:legacy.assets.filter(a=>a.archive).length,revisions:revisions.length,folders:legacy.folders.length,members:all.length,bytes:all.reduce((n,m)=>n+m.bytes,0)};
    return lib.write('migrate',summary,()=>{
      for(const c of legacy.folders)lib.run('INSERT INTO folders VALUES(?,?,?)',key(c.id),c.parent||'',c.name);
      for(const c of legacy.folders)lib.trail(c.id);
      for(const {pk,a,v,index} of revisions){
        lib.addRevision(pk,{newId:a.id,asset:index?a.id:null,folder:a.folder,name:a.name,metadata:a,rev:v.id,seq:index+1,base:v.base||null,date:v.date,
          label:v.label,oldHash:v.hash,legacy:true,recipe:{type:'v1',origin:v.file,legacyInfo:v.info,generated:!v.hash}});
      }
      for(const a of legacy.assets){
        lib.run('UPDATE assets SET current=? WHERE id=?',a.current,a.id);
        lib.index(a.id);
      }
      for(const t of evidence){
        lib.record(t);lib.run('INSERT INTO legacy VALUES(?,?)',t.rel,t.hash);
      }
      h.finish(summary);return summary;
    });
  });
}
function catalogueCheck(dir){
  const marker=mountInfo(dir);
  const db=new DatabaseSync(path.join(dir,'catalog.sqlite'),{readOnly:true,allowExtension:false});
  try{
    const row=db.prepare('SELECT * FROM meta').get();
    checkHead(dir,db,row);
    check(marker.id===row.id && row.schema_version===marker.schema,'Mismatched database generation');
    check(db.prepare('PRAGMA integrity_check(1)').get().integrity_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get(),'Database cannot be restored');
    return row;
  }finally{db.close()}
}
// Only earlier verified backup objects can be linked. Never share live or editable files.
function baseline(lib,parent,previous){
  if(!previous?.dir||!previous.digest)return null;
  try{
    const dir=resolveChecked(previous.dir,'dir');
    check(path.relative(parent,path.dirname(dir))===''&&/^Asset Library backup \d{14}-[0-9a-f]{5}$/.test(path.basename(dir)));
    const file=resolveChecked(path.join(dir,'Backup.json'),'file');
    check(fs.statSync(file).size<=256*1024**2);
    const raw=fs.readFileSync(file);
    check(hash(raw)===previous.digest&&fs.readFileSync(resolveChecked(path.join(dir,'Backup.sha256'),'file'),'utf8').trim()===previous.digest);
    const m=JSON.parse(raw);check(m.schema===1&&m.uuid===lib.uuid&&m.generation<=lib.one('SELECT generation FROM meta').generation);
    return {base:resolveChecked(path.join(dir,'Library'),'dir'),index:new Map(m.files.filter(t=>t.rel.startsWith('Objects/')).map(t=>[t.rel,t]))};
  }catch{return null}
}
async function backup(lib,destination,previous=null){
  const parent=outside(destination,lib.protected);
  return lib.schedule('Backup','Library and working copies',async h=>{
    const meta=lib.one('SELECT * FROM meta');
    const suffix=clock().replace(/[^\d]/g,'').slice(0,14)+'-'+id().slice(0,5);
    const result=await publishTree(parent,'Asset Library backup '+suffix,async dst=>{
      const store=fresh(path.join(dst,'Library')),db=path.join(store,'catalog.sqlite');
      for(const d of ['Objects','Staging','Working','Pins','Transfers','Quarantine'])mkdir(path.join(store,d));
      const copied=[],prior=baseline(lib,parent,previous);
      let sharedBytes=0,shared=0,fallbacks=0;
      const reusable=(rel,item)=>prior?.index.get(rel)?.hash===item.hash&&prior.index.get(rel).bytes===item.bytes;
      const captureObject=async item=>{
        const rel=logical(path.relative(lib.root,lib.blobs.path(item.hash)));
        if(reusable(rel,item)){
          const live=at(lib.root,rel),before=at(prior.base,rel),dest=at(store,rel);
          // An unchanged catalogue row isn't proof of unchanged live bytes.
          await verify(live,item,{signal:h.signal});
          try{
            await verify(before,item,{signal:h.signal});
            const a=fs.statSync(live,{bigint:true}),b=fs.statSync(before,{bigint:true});
            check(a.dev!==b.dev||a.ino!==b.ino,'Unexpected link to live store');
            mkdir(path.dirname(dest));h.check();await f.link(before,dest);
          }catch(err){
            h.check();if(fs.existsSync(dest))throw err;
            // Missing, corrupt, or unsupported hard links get a new independent copy.
            fallbacks++;enough(store,item.bytes);return add(rel,item);
          }
          const measured=await verify(dest,item,{signal:h.signal});
          copied.push({rel,...measured});sharedBytes+=item.bytes;shared++;h.tick(item.bytes);return;
        }
        return add(rel,item);
      };
      const add=async(rel,expect)=>{
        const data=await copyStable(at(lib.root,rel),at(store,rel),expect,h);
        copied.push({rel,...data});
      };
      const items=lib.many('SELECT bytes,hash FROM blobs');
      const mutable=[];
      for(const folder of ['Working','Pins']){
        const src=path.join(lib.root,folder);
        for(const m of await walk(src,{limit:500000,signal:h.signal}))mutable.push({...m,rel:folder+'/'+m.rel});
      }
      const total=items.concat(mutable).reduce((n,m)=>n+m.bytes,0);
      const potential=prior?items.reduce((n,b)=>n+(reusable(logical(path.relative(lib.root,lib.blobs.path(b.hash))),b)?b.bytes:0),0):0;
      enough(store,total-potential+2*fs.statSync(path.join(lib.root,'catalog.sqlite')).size);h.stage('Backing up library',total);
      await add('library.json');
      lib.db.prepare('VACUUM INTO ?').run(db);
      const snap=new DatabaseSync(db);
      try{snap.prepare('DELETE FROM jobs WHERE id=?').run(h.job);saveHead(store,snap,meta)}finally{snap.close()}
      copied.push({rel:'catalog-head.json',...await digest(path.join(store,'catalog-head.json'))});
      copied.push({rel:'catalog.sqlite',...await digest(db)});
      for(const b of items)await captureObject(b);
      for(const item of mutable)await add(item.rel,item);
      check(lib.one('SELECT generation FROM meta').generation===meta.generation,'The library changed during backup. Retry.');
      for(const item of mutable)check(stamp(item.src).mark===item.mark,'Working copies changed during backup');
      for(const folder of ['Working','Pins'])check((await walk(path.join(lib.root,folder),{limit:500000})).length===mutable.filter(t=>t.rel.startsWith(folder+'/')).length,'Working copy membership changed');
      const verified=catalogueCheck(store);
      check(verified.generation===meta.generation,'Backup generation mismatch');
      const manifest={schema:1,uuid:lib.uuid,generation:meta.generation,date:clock(),files:copied,
        includes:['catalogue and history','all original versions, dependencies and representations','working copies and pinned links'],
        excludes:['temporary transfers and staging','local bridge credentials','application settings','external projects and uncaptured files','quarantined or unreferenced data']};
      const index=canon(manifest);writeNew(path.join(dst,'Backup.json'),index);
      writeNew(path.join(dst,'Backup.sha256'),hash(index)+'\n');
      return {count:copied.length,generation:meta.generation,digest:hash(index),shared,sharedBytes,fallbacks,full:!prior,bytes:copied.reduce((n,m)=>n+m.bytes,0)};
    },h);
    lib.write('backup',result,()=>{});
    return {...result,message:'Verified backup of '+result.count+' files created.'};
  });
}
async function restore(source,dest,options={}){
  source=resolveChecked(source,'dir');dest=path.resolve(dest);
  check(!fs.existsSync(dest)&&!inside(source,dest),'Restore into a new folder outside the backup');
  const manifestPath=resolveChecked(path.join(source,'Backup.json'),'file');
  check(fs.statSync(manifestPath).size<256*1024**2,'Backup index is too large');
  const raw=fs.readFileSync(manifestPath);
  check(hash(raw)===fs.readFileSync(resolveChecked(path.join(source,'Backup.sha256'),'file'),'utf8').trim(),'Backup index is damaged');
  const index=JSON.parse(raw);
  check(index.schema===1&&index.files?.length>1,'Invalid backup index');
  if(options.expected)check(index.uuid===options.expected,'This is a different library');
  const from=resolveChecked(path.join(source,'Library'),'dir');
  unique(index.files.map(m=>m.rel));
  return publishTree(path.dirname(dest),path.basename(dest),async dir=>{
    for(const d of ['Objects','Staging','Working','Pins','Transfers','Quarantine'])mkdir(path.join(dir,d));
    enough(dir,index.files.reduce((n,m)=>n+m.bytes,0));
    for(const m of index.files){
      check(/^(?:catalog\.sqlite|library\.json|catalog-head\.json|(?:Objects|Working|Pins)\/.+)$/.test(m.rel),'Unexpected restore target');
      await copyStable(at(from,m.rel),at(dir,m.rel),m,options);
      if(m.rel.startsWith('Pins/'))fs.chmodSync(at(dir,m.rel),0o444);
    }
    const meta=catalogueCheck(dir);
    check(meta.id===index.uuid&&meta.generation===index.generation,'Restored database has the wrong identity or generation');
    const db=new DatabaseSync(path.join(dir,'catalog.sqlite'),{readOnly:true});
    try{
      const files=new Map(index.files.map(t=>[t.rel,t]));
      for(const r of db.prepare('SELECT * FROM blobs').iterate()){
        const expect=files.get('Objects/'+r.hash.slice(0,2)+'/'+r.hash.slice(2));
        check(expect?.hash===r.hash&&expect.bytes===r.bytes,'A required stored file is missing from backup');
      }
    }finally{db.close()}
    return {count:index.files.length,uuid:index.uuid,generation:index.generation,message:'Verified library restored to a new folder.'};
  },options);
}
module.exports={migrate,backup,restore,catalogueCheck};

