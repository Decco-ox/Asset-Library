'use strict';
// Derived visual descriptors are local to this profile and replaceable at any time.
const {DatabaseSync}=require('node:sqlite');
const {fs,at,resolveChecked,check,hash,key}=require('./files.cjs');
const {webImages}=require('./resolver.cjs');
const dim=256;
class VisualIndex{
  constructor(lib,cache){
    this.lib=lib;this.cache=cache;this.file=at(cache.root,'similarity-v1.sqlite');
    this.pending=new Set();
  }
  open(){
    if(this.db||this.disabled)return;
    try{
      resolveChecked(this.file,'file',true);
      if(fs.existsSync(this.file))check(fs.statSync(this.file).nlink===1,'The visual index cannot be a link.');
      this.db=new DatabaseSync(this.file,{allowExtension:false,enableDoubleQuotedStringLiterals:false});
      this.db.exec('PRAGMA trusted_schema=OFF;PRAGMA cache_size=-4096;CREATE TABLE IF NOT EXISTS features(id TEXT PRIMARY KEY,value BLOB NOT NULL) WITHOUT ROWID;');
      this.get=this.db.prepare('SELECT value FROM features WHERE id=?');
      this.put=this.db.prepare('INSERT OR REPLACE INTO features VALUES(?,?)');
    }catch{this.close();this.disabled=true}
  }
  close(){try{this.db?.close()}finally{this.db=null}}
  measure(){try{return fs.statSync(resolveChecked(this.file,'file')).size}catch{return 0}}
  describe(row){
    const {id,rev,name,ext}=row;
    if(!row.thumb)return null;
    let digest=row.thumb;
    if(ext==='blend'){
      const hit=this.cache.read({id,rev});
      if(hit)digest=hit.hash;
    }
    const token=hash('colour-shape-1/'+digest);
    let values=null;
    try{
      const prior=this.get?.get(token)?.value;
      if(prior?.length===dim)values=Buffer.from(prior).toString('base64');
    }catch{this.disabled=true;this.close()}
    if(!values){
      this.pending.add(token);
      if(this.pending.size>1024)this.pending.delete(this.pending.values().next().value);
    }
    return {id,rev,name,ext,token,values};
  }
  query(q){
    this.open();
    if(q.action==='store'){
      check(Array.isArray(q.rows)&&q.rows.length<=96);
      if(!this.db)return false;
      try{
        this.db.exec('BEGIN');
        for(const r of q.rows){
          if(!this.pending.has(r.token))continue;
          const bytes=Buffer.from(r.values,'base64');check(bytes.length===dim);
          this.put.run(r.token,bytes);this.pending.delete(r.token);
        }
        this.db.exec('COMMIT');return true;
      }catch{try{this.db.exec('ROLLBACK')}catch{}this.disabled=true;this.close();return false}
    }
    if(q.action==='seed'){
      const d=this.lib.detail(key(q.id),key(q.rev)),out=d.outputs.find(m=>m.role==='render');
      const thumb=(out?.report.request?.useAsCard&&out)||d.outputs.find(m=>m.role==='thumb')||d.members.find(m=>m.role==='thumb')||
        (webImages.has(d.revision.ext)&&d.members.find(m=>m.role==='entry'));
      check(thumb,'Build a preview or render a library card first.');
      return this.describe({id:q.id,rev:q.rev,ext:d.revision.ext,name:d.asset.name,thumb:thumb.hash});
    }
    check(q.action==='next'&&Number.isSafeInteger(q.after)&&q.after>=0);
    // Keyset pagination avoids rescanning earlier pages. No animated scenes are loaded.
    const rows=this.lib.many(`SELECT a.ordinal,a.id,a.name,v.id AS rev,v.ext,coalesce(
      (SELECT CASE WHEN json_extract(r.report,'$.request.useAsCard') THEN r.hash END FROM representations r WHERE r.rev=v.id AND r.role='render' ORDER BY r.created DESC LIMIT 1),
      (SELECT r.hash FROM representations r WHERE r.rev=v.id AND r.role='thumb' ORDER BY r.created DESC LIMIT 1),
      (SELECT m.hash FROM members m WHERE m.rev=v.id AND m.role='thumb' LIMIT 1),
      CASE WHEN v.ext IN ('png','jpg','jpeg','webp','bmp','gif') THEN (SELECT m.hash FROM members m WHERE m.rev=v.id AND m.role='entry' LIMIT 1) END
      ) AS thumb FROM assets a JOIN revisions v ON v.id=a.current WHERE a.archive=0 AND a.ordinal>? ORDER BY a.ordinal LIMIT 80`,q.after);
    return {items:rows.filter(r=>r.thumb).map(r=>this.describe(r)),after:rows.at(-1)?.ordinal||q.after,end:rows.length<80,scanned:rows.length,disabled:!!this.disabled};
  }
}
module.exports={VisualIndex};

