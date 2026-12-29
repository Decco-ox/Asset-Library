'use strict';
const {DatabaseSync}=require('node:sqlite');
const {fs,path,id,hash,canon,check,clock,key,name,normal,resolveChecked,mkdir,fresh,writeNew,stamp,Blobs}=require('./files.cjs');
const schema=2;
const initial=['Buildings & architecture','Furniture & interiors','Rocks & geology','Trees & vegetation','Animals & wildlife','Characters & creatures','Clothing & armour','Weapons & tools','Environmental props','Materials & textures','Visual effects','Skeletons, rigs & animations'];
const ddl=`
CREATE TABLE meta(id TEXT PRIMARY KEY,schema_version INTEGER NOT NULL,generation INTEGER NOT NULL,created TEXT);
CREATE TABLE folders(id TEXT PRIMARY KEY,parent TEXT NOT NULL,name TEXT NOT NULL);
CREATE INDEX subfolders ON folders(parent);
CREATE TABLE assets(
 ordinal INTEGER PRIMARY KEY,id TEXT NOT NULL UNIQUE,name TEXT NOT NULL,folder TEXT NOT NULL DEFAULT '',
 current TEXT NOT NULL REFERENCES revisions(id) DEFERRABLE INITIALLY DEFERRED,
 archive INTEGER NOT NULL DEFAULT 0 CHECK (archive IN(0,1)),star INTEGER NOT NULL DEFAULT 0 CHECK(star IN(0,1)),
 notes TEXT NOT NULL DEFAULT '',tags TEXT NOT NULL DEFAULT '',attributes TEXT NOT NULL DEFAULT '{}',
 created TEXT NOT NULL,updated TEXT NOT NULL,generation INTEGER NOT NULL DEFAULT 1,
 category_position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX selected_revision ON assets(current);
CREATE INDEX scope ON assets(archive,ordinal);
CREATE INDEX fav ON assets(archive,star);
CREATE INDEX byfolder ON assets(archive,folder);
CREATE INDEX folder_updates ON assets(archive,folder,updated DESC,ordinal DESC);
CREATE INDEX az ON assets(archive,name COLLATE NOCASE,ordinal);
CREATE INDEX bydate ON assets(archive,updated DESC,ordinal DESC);
CREATE INDEX createdorder ON assets(archive,created DESC,ordinal DESC);
CREATE INDEX categoryorder ON assets(archive,category_position,ordinal);
CREATE INDEX categoryposition ON assets(folder,category_position);
CREATE TRIGGER category_add AFTER INSERT ON assets BEGIN
 UPDATE assets SET category_position=1+(SELECT max(category_position) FROM assets WHERE folder=new.folder) WHERE ordinal=new.ordinal;
END;
CREATE TRIGGER category_move AFTER UPDATE OF folder ON assets WHEN new.folder<>old.folder BEGIN
 UPDATE assets SET category_position=1+(SELECT max(category_position) FROM assets WHERE folder=new.folder) WHERE ordinal=new.ordinal;
END;
CREATE TABLE blobs(hash TEXT PRIMARY KEY,bytes INTEGER NOT NULL CHECK(bytes>=0),verified TEXT,problem TEXT);
CREATE TABLE revisions(
 id TEXT PRIMARY KEY,asset TEXT NOT NULL REFERENCES assets(id),seq INTEGER NOT NULL,base TEXT REFERENCES revisions(id) DEFERRABLE INITIALLY DEFERRED,
 date TEXT NOT NULL,label TEXT NOT NULL,entry TEXT NOT NULL,ext TEXT NOT NULL,kind TEXT NOT NULL,
 seal TEXT NOT NULL REFERENCES blobs(hash),legacy TEXT,source TEXT NOT NULL,bytes INTEGER NOT NULL,
 state TEXT NOT NULL,info TEXT NOT NULL,recipe TEXT NOT NULL,UNIQUE(asset,seq)
);
CREATE INDEX descendants ON revisions(base);
CREATE INDEX revision_seal ON revisions(seal);
CREATE INDEX digest_search ON revisions(source);
CREATE INDEX types ON revisions(ext,kind);
CREATE TABLE members(rev TEXT NOT NULL REFERENCES revisions(id),rel TEXT NOT NULL,hash TEXT NOT NULL REFERENCES blobs(hash),role TEXT NOT NULL,origin TEXT,PRIMARY KEY(rev,rel));
CREATE INDEX members_by_hash ON members(hash);
CREATE TABLE edges(rev TEXT NOT NULL REFERENCES revisions(id),from_path TEXT NOT NULL,ref TEXT NOT NULL,kind TEXT NOT NULL,state TEXT NOT NULL,resolved TEXT,detail TEXT);
CREATE INDEX edge_list ON edges(rev);
CREATE TABLE representations(id TEXT PRIMARY KEY,rev TEXT NOT NULL REFERENCES revisions(id),role TEXT NOT NULL,hash TEXT NOT NULL REFERENCES blobs(hash),type TEXT NOT NULL,report TEXT NOT NULL,created TEXT NOT NULL);
CREATE INDEX output_content ON representations(hash);
CREATE INDEX outputs ON representations(rev,role,created DESC);
CREATE TABLE legacy(rel TEXT PRIMARY KEY,hash TEXT NOT NULL REFERENCES blobs(hash));
CREATE INDEX preserved_evidence ON legacy(hash);
CREATE TABLE sets(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
CREATE TABLE in_set(collection TEXT REFERENCES sets(id) ON DELETE CASCADE,asset TEXT REFERENCES assets(id),PRIMARY KEY(collection,asset));
CREATE INDEX asset_sets ON in_set(asset);
CREATE TABLE saved(id TEXT PRIMARY KEY,name TEXT NOT NULL,query TEXT NOT NULL);
CREATE TABLE events(num INTEGER PRIMARY KEY,date TEXT NOT NULL,op TEXT NOT NULL,info TEXT NOT NULL);
CREATE TABLE jobs(id TEXT PRIMARY KEY,op TEXT NOT NULL,subject TEXT,start TEXT NOT NULL,end TEXT,state TEXT NOT NULL,message TEXT,result TEXT);
CREATE INDEX recent_jobs ON jobs(start DESC);
CREATE TABLE work(id TEXT PRIMARY KEY,rev TEXT REFERENCES revisions(id),role TEXT NOT NULL,entry TEXT NOT NULL,created TEXT NOT NULL,captured TEXT);
CREATE INDEX work_history ON work(rev);
CREATE TABLE receipts(id TEXT PRIMARY KEY,rev TEXT REFERENCES revisions(id),date TEXT NOT NULL,role TEXT NOT NULL,report TEXT NOT NULL);
CREATE INDEX receipts_by_rev ON receipts(rev,date DESC);
CREATE TABLE docs(id INTEGER PRIMARY KEY,content TEXT NOT NULL);
CREATE VIRTUAL TABLE lookup USING fts5(content,content='docs',content_rowid='id',tokenize='trigram');
CREATE TRIGGER docs_insert AFTER INSERT ON docs BEGIN INSERT INTO lookup(rowid,content) VALUES(new.id,new.content); END;
CREATE TRIGGER docs_delete AFTER DELETE ON docs BEGIN INSERT INTO lookup(lookup,rowid,content) VALUES('delete',old.id,old.content); END;
CREATE TRIGGER docs_update AFTER UPDATE ON docs BEGIN
 INSERT INTO lookup(lookup,rowid,content) VALUES('delete',old.id,old.content);
 INSERT INTO lookup(rowid,content) VALUES(new.id,new.content); END;
CREATE TRIGGER immutable_revision BEFORE UPDATE ON revisions BEGIN SELECT RAISE(ABORT,'Revision is immutable');END;
CREATE TRIGGER permanent_revision BEFORE DELETE ON revisions BEGIN SELECT RAISE(ABORT,'Revision is retained');END;
CREATE TRIGGER asset_retention BEFORE DELETE ON assets BEGIN SELECT RAISE(ABORT,'Archive assets instead');END;
`;
const parsed=(s,fallback={})=>s?JSON.parse(s):fallback;
const outAsset=r=>({...r,attributes:parsed(r.attributes),archive:!!r.archive,star:!!r.star});
function text(t,limit=100000){check(typeof t==='string' && t.length<=limit && !t.includes('\0'),'Invalid or oversized text');return t}
function fieldlist(x) {
  const fields=['author','source','licence','owner','units','review','project','acquired','proof','application','description'];
  check(x && typeof x==='object' && !Array.isArray(x),'Invalid metadata');
  return Object.fromEntries(Object.entries(x).map(([k,v])=>{check(fields.includes(k),'Unknown metadata field');return [k,text(v,4000)]}));
}
function mountInfo(root){
  root=resolveChecked(root,'dir');
  const marker=resolveChecked(path.join(root,'library.json'),'file');
  check(fs.statSync(marker).size<4096,'Invalid library marker');
  const data=JSON.parse(fs.readFileSync(marker,'utf8'));
  check(data.schema===schema && data.product==='Asset Library 2' && key(data.id),'Wrong library type or version');
  resolveChecked(path.join(root,'catalog.sqlite'),'file');
  for(const dir of ['Objects','Staging','Working','Pins','Transfers'])resolveChecked(path.join(root,dir),'dir');
  return data;
}
// The checkpoint is independent of SQLite. A rolled-back database with a valid
// library ID must still belong to the expected event history.
function headAt(db,generation){
  if(!generation)return 'initial';
  const e=db.prepare('SELECT num,date,op,info FROM events WHERE num=?').get(generation);
  check(e,'The catalogue event history is incomplete. Use recovery.');return hash(canon(e));
}
function saveHead(root,db,meta){
  const doc={schema:1,id:meta.id,generation:meta.generation,head:headAt(db,meta.generation)};
  const temp=path.join(root,'checkpoint-'+id()+'.tmp');
  writeNew(temp,JSON.stringify(doc));
  const target=path.join(root,'catalog-head.json');resolveChecked(target,null,true);
  fs.renameSync(temp,target);
}
function checkHead(root,db,meta){
  const target=path.join(root,'catalog-head.json');
  if(!fs.existsSync(target))return false;
  const stored=resolveChecked(target,'file');check(fs.statSync(stored).size<4096,'Invalid catalogue checkpoint');
  const doc=JSON.parse(fs.readFileSync(stored,'utf8'));
  check(doc.schema===1&&doc.id===meta.id&&Number.isSafeInteger(doc.generation)&&doc.generation>=0&&doc.generation<=meta.generation,'The catalogue is older than its checkpoint. Preserve this folder and restore a verified backup.');
  check(doc.head===headAt(db,doc.generation),'Catalogue event history differs from the checkpoint. Use a verified backup.');
  return doc.generation===meta.generation;
}
class Catalog{
  static init(root,{blank=false}={}){
    const dest=fresh(root),uuid=id();
    for(const dir of ['Objects','Staging','Working','Pins','Transfers','Quarantine'])mkdir(path.join(dest,dir));
    const db=new DatabaseSync(path.join(dest,'catalog.sqlite'));
    try{
      db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;'+ddl);
      db.prepare('INSERT INTO meta VALUES(?,?,0,?)').run(uuid,schema,clock());
      if(!blank)initial.forEach((n,i)=>db.prepare('INSERT INTO folders VALUES(?,?,?)').run('c'+i,'',n));
      db.exec('COMMIT');
    }finally{db.close()}
    writeNew(path.join(dest,'library.json'),JSON.stringify({product:'Asset Library 2',id:uuid,schema},null,2));
    return uuid;
  }
  constructor(root,opts={}){
    this.root=resolveChecked(root,'dir');this.opts=opts;
    const marker=mountInfo(root);this.uuid=marker.id;
    if(opts.expected)check(marker.id===opts.expected,'The selected library has a different identity. Reconnect the correct volume.');
    this.blobs=new Blobs(root);
    try {
      if(opts.readOnly){
        this.db=new DatabaseSync(path.join(this.root,'catalog.sqlite'),{readOnly:true,allowExtension:false,enableDoubleQuotedStringLiterals:false});
        this.db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=2000; BEGIN;');
        const meta=this.one('SELECT * FROM meta');
        check(meta?.id===marker.id&&meta.schema_version===schema,'Catalogue identity mismatch');checkHead(this.root,this.db,meta);
        this.readOnly=true;this.protected=[this.root,...(opts.protected||[])];this.totals=new Map();
        this.ordered=!!this.one("SELECT 1 FROM pragma_table_info('assets') WHERE name='category_position'");this.recovery=[];return;
      }
      const owner=path.join(root,'writer.sqlite');resolveChecked(owner,null,true);
      this.lock=new DatabaseSync(owner);
      try{this.lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS owner(id TEXT)')}
      catch{throw new Error('This library is in use. Close the other window before continuing.')}
      this.db=new DatabaseSync(path.join(root,'catalog.sqlite'),{enableForeignKeyConstraints:true,enableDoubleQuotedStringLiterals:false,allowExtension:false});
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-32768;');
      const meta=this.one('SELECT * FROM meta');
      check(meta?.id===marker.id && meta.schema_version===schema,'Catalogue and marker do not match. Use a verified backup.');
      const sameHead=checkHead(this.root,this.db,meta);
      check(meta.generation===(this.one('SELECT max(num) AS n FROM events').n||0),'This database and its history disagree');
      this.queue=Promise.resolve();this.currentJobs=new Map();
      this.ordered=!!this.one("SELECT 1 FROM pragma_table_info('assets') WHERE name='category_position'");
      this.totals=new Map();
      this.protected=[root,...(opts.protected||[])];this.busy=false;
      this.recovery=[];this.startupPending=false;
      const file=path.join(this.root,'catalog.sqlite'),integrity=require('./integrity.cjs');
      if(opts.browseDuringCheck&&fs.statSync(file).size>=(opts.checkThreshold??64*1024**2)){
        this.startupPending=true;this.db.exec('PRAGMA query_only=ON;');
        const current=this.one('PRAGMA data_version').data_version,mark=stamp(file).mark;
        const task=integrity.inBackground(file,this.uuid,meta.generation);this.verifier=task.worker;
        this.ready=task.ready.then(()=>{
          if(!this.db)return false;
          const currentMeta=this.one('SELECT * FROM meta');
          check(mountInfo(this.root).id===this.uuid&&currentMeta.id===this.uuid&&currentMeta.generation===meta.generation&&
            this.one('PRAGMA data_version').data_version===current&&mark===stamp(file).mark,'Library changed during startup. Reopen it.');
          const verifiedHead=checkHead(this.root,this.db,currentMeta);
          check(!sameHead||verifiedHead,'The catalogue checkpoint changed during startup');
          this.db.exec('PRAGMA query_only=OFF;');
          this.finishStartup(currentMeta,verifiedHead);this.startupPending=false;return true;
        }).catch(e=>{
          if(this.db){
            this.startupError='Library locked for recovery. '+e.message;this.storageWarning=this.startupError;
            this.readOnly=true;this.startupPending=false;this.db.exec('PRAGMA query_only=ON;');
          }
          return false;
        }).finally(()=>{this.verifier=null});
      }else{
        integrity.inspectDatabase(this.db);this.finishStartup(meta,sameHead);this.ready=Promise.resolve(true);
      }
    }catch(e){this.close();throw e}
  }
  finishStartup(meta,sameHead){
      if(!sameHead)saveHead(this.root,this.db,meta);
      this.recovery=[];
      for(const entry of fs.readdirSync(path.join(this.root,'Staging'),{withFileTypes:true})){
        if(!entry.isDirectory()||entry.isSymbolicLink()||!/^[a-f0-9-]{36}$/.test(entry.name))continue;
        const target=path.join(mkdir(path.join(this.root,'Quarantine')),entry.name);
        try{
          check(!fs.existsSync(target),'Already in quarantine');
          const source=resolveChecked(path.join(this.root,'Staging',entry.name),'dir');
          fs.renameSync(source,target);this.recovery.push({id:entry.name,action:'isolated'});
        }catch{this.recovery.push({id:entry.name,action:'inspect staging'})}
      }
      this.db.prepare("UPDATE jobs SET state='interrupted',end=?,message='Interrupted before completion. Review staging and retry.' WHERE state='running'").run(clock());
  }
  writable(){
    check(!this.readOnly,this.startupError||'Read-only library');
    check(!this.startupPending,'Verifying the catalogue. You can browse while it finishes.');
  }
  close(){
    this.verifier?.terminate();
    try{this.db?.close()} finally{this.db=null;this.lock?.close();this.lock=null}
  }
  one(s,...params){return this.db.prepare(s).get(...params)}
  many(s,...params){return this.db.prepare(s).all(...params)}
  run(s,...params){this.writable();return this.db.prepare(s).run(...params)}
  write(op,data,fn) {
    this.writable();
    const marker=mountInfo(this.root);check(marker.id===this.uuid,'Library changed while open. Reconnect.');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const value=fn();
      check(!(value instanceof Promise),'Write transaction must be synchronous');
      this.run('INSERT INTO events(date,op,info) VALUES(?,?,?)',clock(),op,JSON.stringify(data));
      this.run('UPDATE meta SET generation=generation+1');
      this.opts.fault?.('beforeCommit',op);
      this.db.exec('COMMIT');this.totals.clear();
      try{saveHead(this.root,this.db,this.one('SELECT * FROM meta'));this.storageWarning=null}
      catch(e){this.storageWarning='Changes saved. The recovery checkpoint needs attention. '+e.message}
      return value;
    }catch(e){try{this.db.exec('ROLLBACK')}catch{}throw e}
  }
  record(obj){
    this.run('INSERT INTO blobs VALUES(?,?,?,NULL) ON CONFLICT(hash) DO UPDATE SET verified=excluded.verified,problem=NULL WHERE bytes=excluded.bytes',obj.hash,obj.bytes,clock());
    check(this.one('SELECT bytes FROM blobs WHERE hash=?',obj.hash).bytes===obj.bytes,'Recorded length mismatch');
  }
  asset(k){
    const a=this.one('SELECT * FROM assets WHERE id=?',key(k));check(a,'Choose an existing asset');return outAsset(a);
  }
  revision(k,v){
    const r=this.one('SELECT * FROM revisions WHERE id=? AND asset=?',key(v),key(k));check(r,'Revision does not belong to this asset');
    return {...r,info:parsed(r.info),recipe:parsed(r.recipe)};
  }
  members(v) {return this.many('SELECT m.*,b.bytes,b.verified,b.problem FROM members m JOIN blobs b ON b.hash=m.hash WHERE rev=? ORDER BY rel',key(v))}
  outputs(v){return this.many('SELECT r.*,b.bytes,b.problem FROM representations r JOIN blobs b ON b.hash=r.hash WHERE rev=? ORDER BY r.created DESC',key(v)).map(r=>({...r,report:parsed(r.report)}))}
  folder(k){if(k)check(this.one('SELECT 1 FROM folders WHERE id=?',key(k)),'Unknown category');return k||''}
  trail(k){
    const names=[],seen=new Set();
    while(k){
      check(!seen.has(k)&&seen.size<100,'Category cycle or invalid depth');seen.add(k);
      const t=this.one('SELECT parent,name FROM folders WHERE id=?',key(k));check(t,'Missing category');
      names.unshift(t.name);k=t.parent;
    }
    return names.join(' / ');
  }
  index(k){
    const a=this.asset(k);
    const terms=[a.name,this.trail(a.folder),a.notes,a.tags,...Object.values(a.attributes)];
    for(const v of this.many('SELECT label,entry,ext,recipe FROM revisions WHERE asset=?',k))terms.push(v.label,v.entry,v.ext,parsed(v.recipe).tool||'');
    for(const row of this.many('SELECT rel FROM members JOIN revisions ON rev=id WHERE asset=?',k))terms.push(row.rel);
    const raw=normal(terms.join('\n'));
    const content=raw+'\n'+raw.replace(/[-_/\\.,]+/g,' ');
    this.run('INSERT INTO docs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET content=excluded.content',a.ordinal,content);
  }
  detail(k,v){
    const a=this.asset(k),r=this.revision(k,v||a.current);
    return {asset:a,revision:r,members:this.members(r.id),edges:this.many('SELECT * FROM edges WHERE rev=?',r.id),outputs:this.outputs(r.id),
      history:this.many("SELECT id,seq,date,label,ext,entry,base,bytes,state,seal,source,coalesce(json_extract(recipe,'$.generated'),0) AS generated FROM revisions WHERE asset=? ORDER BY seq DESC",k),
      work:this.many('SELECT id,role,entry,created,captured FROM work WHERE rev=? ORDER BY created DESC',r.id),
      sets:this.many('SELECT collection FROM in_set WHERE asset=?',k).map(t=>t.collection),
      receipts:this.many('SELECT * FROM receipts WHERE rev=? ORDER BY date DESC LIMIT 12',r.id).map(i=>({...i,report:parsed(i.report)})),
      trail:this.trail(a.folder)};
  }
  overview(){
    return {uuid:this.uuid,checking:!!this.startupPending,locked:this.startupError,recovery:this.recovery,storageWarning:this.storageWarning,generation:this.one('SELECT generation FROM meta').generation,root:this.root,
      folders:this.many('SELECT f.*,(SELECT count(*) FROM assets a WHERE a.folder=f.id AND a.archive=0) AS count FROM folders f ORDER BY f.rowid'),
      sets:this.many('SELECT * FROM sets ORDER BY name COLLATE NOCASE'),saved:this.many('SELECT * FROM saved ORDER BY name').map(s=>({...s,query:JSON.parse(s.query)})),
      counts:this.one(`SELECT (SELECT count(*) FROM assets) AS total,(SELECT count(*) FROM assets WHERE archive=1) AS archived,
        (SELECT count(*) FROM assets WHERE archive=0 AND star=1) AS favourites,
        (SELECT count(*) FROM revisions) AS revisions,(SELECT coalesce(sum(bytes),0) FROM blobs) AS stored`),
      types:this.many('SELECT DISTINCT ext FROM revisions ORDER BY ext').map(t=>t.ext),jobs:this.jobs(24),
      staging:fs.readdirSync(path.join(this.root,'Staging')).length};
  }
  previousDetails(id){
    this.asset(id);
    const edits=this.many("SELECT events.num,events.date,json_extract(i.value,'$.before') AS changes FROM events JOIN json_each(events.info,'$.items') i ON events.op='metadata' WHERE json_extract(i.value,'$.id')=? ORDER BY events.num DESC LIMIT 40",id);
    return edits.map(t=>{const before=parsed(t.changes);if(typeof before.attributes==='string')before.attributes=parsed(before.attributes);return {id:t.num,date:t.date,before}})
  }
  jobReport(job){const r=this.one('SELECT * FROM jobs WHERE id=?',key(job));check(r,'Unknown job');return {...r,result:r.result?parsed(r.result):null}}
  jobs(n=200){return this.many('SELECT id,op,subject,start,end,state,message FROM jobs ORDER BY start DESC LIMIT ?',n)}

  browse(q={}){
    const {scope='all',folder='',set='',type='',kind='',filter='',sort='library'}=q;
    const query=normal(text(q.query||'',1000).trim());
    const args=[+(scope==='archived')],where=['a.archive=?'];
    const offset=Math.max(0,Math.trunc(+q.offset||0)),limit=Math.min(300,Math.max(1,Math.trunc(+q.limit||100)));
    let docs='';
    if(query){
      if([...query].length>=3&&!folder){
        where.push('a.ordinal IN (SELECT rowid FROM lookup WHERE lookup MATCH ?)');args.push('"'+query.replaceAll('"','""')+'"');
      }else{docs=' JOIN docs ON docs.id=a.ordinal';where.push('instr(docs.content,?)>0');args.push(query)}
    }
    if(folder){
      where.push('a.folder IN (WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT f.id FROM folders f JOIN tree ON f.parent=tree.id) SELECT id FROM tree)');
      args.push(key(folder));
    }
    if(set){where.push('a.id IN (SELECT asset FROM in_set WHERE collection=?)');args.push(key(set))}
    if(scope==='stars')where.push('a.star=1');
    if(scope==='recent'){
      const recent=(q.recent||[]).slice(0,100).map(key);
      where.push('a.id IN (SELECT value FROM json_each(?))');args.push(JSON.stringify(recent));
    }
    if(type){where.push('a.id IN (SELECT asset FROM revisions WHERE ext=?)');args.push(text(type,36))}
    if(kind){where.push('v.kind=?');args.push(text(kind,30))}
    const flags={
      attention:`(v.state IN ('incomplete','unknown') OR EXISTS (SELECT 1 FROM members m JOIN blobs b ON b.hash=m.hash WHERE m.rev=v.id AND b.problem IS NOT NULL))`,
      missing:"v.state='incomplete'",unknown:"v.state='unknown'",complete:"v.state IN ('complete','embedded')",
      animated:"json_array_length(v.info,'$.actions')>0",rigged:"coalesce(json_extract(v.info,'$.bones'),0)>0",
      history:'(SELECT count(*) FROM revisions h WHERE h.asset=a.id)>1',
      issues:'EXISTS (SELECT 1 FROM members m JOIN blobs b ON b.hash=m.hash WHERE m.rev=v.id AND b.problem IS NOT NULL)',
      tagged:"a.tags<>''"
    };
    flags.attention="("+flags.attention+" OR coalesce(json_extract(v.info,'$.validation.warnings'),0)>0 OR json_array_length(v.recipe,'$.issues')>0)";
    if(scope==='review')where.push(flags.attention);
    if(filter){check(Object.hasOwn(flags,filter),'Unknown filter');where.push(flags[filter])}
    if(q.triangles>0){where.push("CAST(json_extract(v.info,'$.triangles') AS INTEGER)<=?");args.push(Math.trunc(+q.triangles))}
    for(const field of ['author','licence','review','application']){
      if(!q[field])continue;
      where.push(`instr(lower(json_extract(a.attributes,'$.${field}')),lower(?))>0`);args.push(text(q[field],256));
    }
    if(q.tag){where.push("instr(lower(a.tags),lower(?))>0");args.push(text(q.tag,256))}
    const orders={library:'a.ordinal',name:'a.name COLLATE NOCASE,a.ordinal',reverse:'a.name COLLATE NOCASE DESC,a.ordinal',newest:'a.created DESC,a.ordinal DESC',updated:'a.updated DESC,a.ordinal DESC',size:'v.bytes DESC,a.ordinal',variety:this.ordered?'a.category_position,a.ordinal':'row_number() OVER(PARTITION BY a.folder ORDER BY a.ordinal),a.ordinal'};
    let order=Object.hasOwn(orders,sort)?orders[sort]:orders.library;
    const full=' FROM assets a JOIN revisions v ON v.id=a.current';
    const base=' FROM assets a',conditions=docs+' WHERE '+where.join(' AND ');
    const needVersion=/\bv\./.test(conditions);
    const sql=(needVersion||sort==='size'?full:base)+conditions;
    const totalKey=JSON.stringify([conditions,args]);
    let total=this.totals.get(totalKey);
    if(total==null||filter==='issues'||filter==='attention'||scope==='review'){
      total=this.one('SELECT count(*) AS n'+(needVersion?full:base)+conditions,...args).n;
      if(this.totals.size>150)this.totals.clear();
      this.totals.set(totalKey,total);
    }
    if(scope==='recent'){order='(SELECT key FROM json_each(?) WHERE value=a.id)';args.push(JSON.stringify(q.recent.slice(0,100)))}
    const page=full+' WHERE a.ordinal IN (SELECT a.ordinal'+sql+' ORDER BY '+order+' LIMIT ? OFFSET ?) ORDER BY '+order;
    const usePage=scope!=='recent'&&!order.startsWith('row_number');
    const rows=this.many(`SELECT a.id,a.name,a.folder,a.current,a.archive,a.star,a.generation,a.tags,a.updated,v.ext,v.kind,v.bytes,v.state,v.seq,
      (SELECT group_concat(DISTINCT ext) FROM revisions WHERE asset=a.id) AS types,
      (SELECT count(*) FROM revisions WHERE asset=a.id) AS versions,
      (CASE WHEN v.ext IN ('glb','gltf') THEN coalesce(json_extract(v.info,'$.playable'),0) ELSE 0 END) OR EXISTS(SELECT 1 FROM representations r WHERE r.rev=v.id AND r.role IN ('preview','display')) OR EXISTS(SELECT 1 FROM members m WHERE m.rev=v.id AND m.role IN ('preview','display')) AS canPreview,
      (SELECT r.id FROM representations r WHERE r.rev=v.id AND r.role='render' ORDER BY r.created DESC LIMIT 1) AS renderKey,
      coalesce((SELECT json_extract(r.report,'$.request.useAsCard') FROM representations r WHERE r.rev=v.id AND r.role='render' ORDER BY r.created DESC LIMIT 1),0) OR EXISTS(SELECT 1 FROM representations r WHERE r.rev=v.id AND r.role='thumb') OR EXISTS(SELECT 1 FROM members m WHERE m.rev=v.id AND m.role='thumb') AS thumb,
      EXISTS(SELECT 1 FROM members m JOIN blobs b ON b.hash=m.hash WHERE m.rev=v.id AND b.problem IS NOT NULL) AS broken`+(usePage?page:full+conditions+' ORDER BY '+order+' LIMIT ? OFFSET ?'),...args,limit,offset);
    if(query||type){
      for(const a of rows){
        a.matched=this.many(`SELECT seq,entry,label,ext FROM revisions WHERE asset=? ORDER BY seq`,a.id)
          .filter(r=>(!type||r.ext===type)&&(!query||normal([r.entry,r.label,r.ext].join(' ')).includes(query))).map(v=>v.seq);
      }
    }
    return {rows,offset,total};
  }
  edit(q){
    const op=q.action;
    check(['archive','star','metadata','move','current','collect'].includes(op),'Unsupported edit');
    const selected=q.items||[{id:q.id,generation:q.generation}];
    check(Array.isArray(selected)&&selected.length>0&&selected.length<=10000,'Invalid selection');
    check(new Set(selected.map(i=>key(i.id))).size===selected.length,'Duplicate selection');
    if(op==='current')check(selected.length===1,'Choose one asset');
    const data={items:[],value:op==='metadata'?undefined:q.value};
    return this.write(op,data,()=>{
      for(const row of selected){
        const a=this.asset(row.id);
        check(row.generation===a.generation,'The selection changed. Refresh before editing.');
        const delta={};
        if(op==='archive'||op==='star'){check(typeof q.value==='boolean');delta[op]=+q.value}
        if(op==='metadata'){
          const v=q.value;
          if(Object.hasOwn(v,'name')){check(selected.length===1);delta.name=name(v.name)}
          if(Object.hasOwn(v,'notes'))delta.notes=text(v.notes);
          if(Object.hasOwn(v,'tags'))delta.tags=text(v.tags,4000);
          if(v.attributes)delta.attributes=JSON.stringify({...a.attributes,...fieldlist(v.attributes)});
          check(Object.keys(delta).length>0,'Nothing to save');
        }
        if(op==='move')delta.folder=this.folder(q.value);
        if(op==='current'){check(q.value,'Choose a revision');delta.current=this.revision(a.id,q.value).id}
        if(op==='collect'){
          check(this.one('SELECT 1 FROM sets WHERE id=?',key(q.value)),'Missing collection');
          this.run(q.remove?'DELETE FROM in_set WHERE collection=? AND asset=?':'INSERT OR IGNORE INTO in_set VALUES(?,?)',q.value,a.id);
        }
        const before={};for(const k of Object.keys(delta))before[k]=a[k];
        if(delta.attributes)before.attributes=Object.fromEntries(Object.keys(JSON.parse(delta.attributes)).map(k=>[k,a.attributes[k]||'']));
        this.run('UPDATE assets SET '+[...Object.keys(delta).map(k=>k+'=?'),'updated=?','generation=generation+1'].join(',')+' WHERE id=?',...Object.values(delta),clock(),a.id);
        if(['metadata','move','current'].includes(op))this.index(a.id);
        data.items.push({id:a.id,before,generation:a.generation+1});
      }
      return {items:data.items.map(i=>({id:i.id,generation:i.generation}))};
    });
  }
  organise(q){
    const op=q.action,k=q.id?key(q.id):id();
    return this.write('organise',{action:op,id:k},()=>{
      if(op==='folder')this.run('INSERT INTO folders VALUES(?,?,?)',k,this.folder(q.parent),name(q.name));
      else if(op==='renameFolder'||op==='moveFolder'){
        this.folder(k);
        if(op==='moveFolder'){
          this.run('UPDATE folders SET parent=? WHERE id=?',this.folder(q.parent),k);this.trail(k);
        }else this.run('UPDATE folders SET name=? WHERE id=?',name(q.name),k);
        for(const a of this.many('WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT f.id FROM folders f JOIN tree t ON f.parent=t.id) SELECT id FROM assets WHERE folder IN (SELECT id FROM tree)',k))this.index(a.id);
      }else if(op==='removeFolder'){
        this.folder(k);check(!this.one('SELECT id FROM assets WHERE folder=? UNION SELECT id FROM folders WHERE parent=? LIMIT 1',k,k),'Only empty categories can be removed, including their archived contents');
        this.run('DELETE FROM folders WHERE id=?',k);
      }else if(op==='newSet')this.run('INSERT INTO sets VALUES(?,?)',k,name(q.name));
      else if(op==='removeSet')this.run('DELETE FROM sets WHERE id=?',k);
      else if(op==='saveSearch')this.run('INSERT INTO saved VALUES(?,?,?)',k,name(q.name),text(JSON.stringify(q.query),20000));
      else if(op==='removeSearch')this.run('DELETE FROM saved WHERE id=?',k);
      else throw Error('Unknown organisation command');
      return {id:k};
    });
  }
}
module.exports={Catalog,mountInfo,schema,text,fieldlist,parsed,saveHead,checkHead};

