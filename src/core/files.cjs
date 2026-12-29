'use strict';
// Files in a revision are addressed by digest. Never give editors a hard link to a blob.
const fs = require('node:fs'), f = fs.promises, path = require('node:path');
const {randomUUID:id, createHash} = require('node:crypto');
const hash = x => createHash('sha256').update(x).digest('hex');
const canon = x => x === null || typeof x !== 'object' ? JSON.stringify(x)
  : Array.isArray(x) ? '[' + x.map(canon).join(',') + ']'
  : '{' + Object.keys(x).filter(k => x[k] !== undefined).sort().map(k => JSON.stringify(k)+':'+canon(x[k])).join(',') + '}';
const check = (truth, msg='Invalid request') => { if (!truth) throw new Error(msg) };
const clock = () => new Date().toISOString();
function key(s) {
  check(typeof s==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(s), 'Invalid record ID');
  return s;
}
function name(s,n=256) {
  check(typeof s === 'string' && s.trim() && s.length<=n && !/[\u0000-\u001f]/.test(s),'Enter a valid name');
  return s.trim();
}
const device=/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i;
function logical(s) {
  check(typeof s === 'string' && s.length>0 && s.length<32000,'Missing or invalid member path');
  const bits=s.replaceAll('\\','/').split('/');
  check(bits.length<=100 && bits.every(t=>t && t.length<=255 && !/[\x00-\x1f<>:"|?*]/.test(t) && !/[. ]$/.test(t) && !device.test(t)), 'Unsafe, absolute or ambiguous member path: '+s.slice(0,256));
  return bits.join('/');
}
const cleanName = s => {
  const a=String(s).replace(/[\x00-\x1f<>:"/\\|?*]/g,'_').slice(0,95).trim().replace(/[. ]+$/,'');
  return a&&!device.test(a) ? a : 'Asset';
};
// Protect the standard legacy installation on any local drive, including removable drives.
function legacyLocations(home) {
  if(process.platform!=='win32')return [path.join(path.parse(home).root,'Asset Library')];
  return Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ',letter=>letter+':\\Asset Library');
}
function inside(root,p) {
  const piece=path.relative(path.resolve(root),path.resolve(p));
  return !path.isAbsolute(piece) && piece!=='..' && !piece.startsWith('..'+path.sep);
}
function local(s) {
  check(typeof s==='string' && path.isAbsolute(s) && !s.includes('\x00'),'Choose an absolute local path');
  if(process.platform==='win32')check(/^[a-z]:[\\/]/i.test(s) && !s.slice(2).includes(':'),'Only local drive paths are supported');
  const v=path.resolve(s),base=path.parse(v).root;
  if(v!==base) logical(v.slice(base.length));
  return v;
}
function normal(s){return s.normalize('NFC').toLowerCase()}
function resolveChecked(s, kind, allowMissing=false) {
  const file=local(s), base=path.parse(file).root;
  let p=base;
  for(const step of file.slice(base.length).split(path.sep).filter(Boolean)){
    p=path.join(p,step);
    const info=fs.lstatSync(p,{throwIfNoEntry:false});
    if(!info && allowMissing)return file;
    check(info, 'File or folder is unavailable: '+p);
    check(!info.isSymbolicLink(),'Links and junctions are not supported: '+p);
    if(p!==file)check(info.isDirectory(),'Not a folder: '+p);
    else if(kind==='file')check(info.isFile(),'Expected a file: '+p);
    else if(kind==='dir')check(info.isDirectory(),'Expected a folder: '+p);
  }
  const real=fs.realpathSync.native(file);
  check(path.relative(real,file)==='','Resolved path differs from selected path: '+file);
  return real;
}
function at(root,member) {
  const dest=path.resolve(root,...logical(member).split('/'));
  check(inside(root,dest) && dest!==path.resolve(root),'Outside the selected folder');
  return dest;
}
function unique(items) {
  const all=new Set();
  for(const item of items){
    const v=normal(logical(item));
    check(!all.has(v),'Package name collision: '+item); all.add(v);
  }
  for(const item of all) {
    let p=item;
    while(p.includes('/')) {p=p.slice(0,p.lastIndexOf('/'));check(!all.has(p),'File and directory conflict: '+item)}
  }
}
function mkdir(p) {
  resolveChecked(p,null,true);
  fs.mkdirSync(p,{recursive:true});return resolveChecked(p,'dir');
}
function fresh(p) {
  const parent=resolveChecked(path.dirname(p),'dir');
  const dest=at(parent,path.basename(p));
  check(!fs.existsSync(dest),'Destination already exists. Choose a new folder.');
  fs.mkdirSync(dest);return resolveChecked(dest,'dir');
}
function writeNew(filename,value) {
  mkdir(path.dirname(filename));
  fs.writeFileSync(filename,value,{flag:'wx',flush:true});
}
function stamp(p) {
  const s=fs.statSync(p,{bigint:true});
  check(s.isFile(),'Expected a normal file: '+p);
  return {bytes:Number(s.size),mark:[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')};
}
async function digest(src,hooks={}) {
  const sum=createHash('sha256');let bytes=0;
  for await(const buf of fs.createReadStream(src,{highWaterMark:1024*1024})) {
    hooks.signal?.throwIfAborted();sum.update(buf);bytes+=buf.length;
    hooks.tick?.(buf.length);
  }
  return {hash:sum.digest('hex'),bytes};
}
async function verify(src,expected,hooks={}) {
  resolveChecked(src,'file');
  const before=stamp(src);
  check(before.bytes===expected.bytes,'File length mismatch: '+path.basename(src));
  const measured=await digest(src,hooks);
  check(measured.hash===expected.hash && measured.bytes===expected.bytes && before.mark===stamp(src).mark,
    'File failed SHA-256 verification: '+path.basename(src));
  return measured;
}
function enough(dest,bytes) {
  const s=fs.statfsSync(dest);
  check(s.bavail*s.bsize >= bytes + 16*1024*1024,'Not enough free space to stage and verify this package');
}
async function copyStable(src,dst,expect=null,hooks={}) {
  src=resolveChecked(src,'file');
  const before=stamp(src);
  if(expect?.mark)check(before.mark===expect.mark,'File changed after discovery: '+path.basename(src));
  if(expect?.bytes!==undefined)check(before.bytes===expect.bytes,'Source length mismatch: '+path.basename(src));
  mkdir(path.dirname(dst));
  const out=await f.open(dst,'wx');
  const sum=createHash('sha256');let bytes=0;
  try {
    for await (const b of fs.createReadStream(src,{highWaterMark:1024*1024})) {
      hooks.signal?.throwIfAborted();sum.update(b);bytes+=b.length;
      let i=0;
      while(i<b.length){const {bytesWritten}=await out.write(b,i,b.length-i);check(bytesWritten,'Short write');i+=bytesWritten}
      hooks.tick?.(b.length);
    }
    await out.sync();
  }finally{await out.close()}
  check(before.mark===stamp(src).mark&&bytes===before.bytes,'Source changed during copy: '+path.basename(src));
  const got={hash:sum.digest('hex'),bytes};
  if(expect?.hash)check(got.hash===expect.hash,'File hash mismatch: '+path.basename(src));
  await verify(dst,got,{signal:hooks.signal});
  return got;
}
async function walk(root,{limit=50000,signal}={}) {
  root=resolveChecked(root,'dir');
  const items=[];
  async function descend(dir,depth) {
    check(depth<80,'Directory tree too deep');
    for(const entry of await f.readdir(dir,{withFileTypes:true})){
      signal?.throwIfAborted();
      const src=path.join(dir,entry.name);
      check(!entry.isSymbolicLink(),'Link in package: '+src);
      if(entry.isDirectory()){resolveChecked(src,'dir');await descend(src,depth+1)}
      else {
        check(entry.isFile(),'Not a regular file: '+src);
        items.push({src,rel:logical(path.relative(root,src)),...stamp(src)});
        check(items.length<=limit,'Too many files in one package. Choose a narrower root.');
      }
    }
  }
  await descend(root,0);unique(items.map(m=>m.rel));
  return items.sort((a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0);
}
function outside(candidate,protectedPaths) {
  const p=resolveChecked(candidate,'dir');
  for(const r of protectedPaths) if(r) check(!inside(r,p),'Choose a folder outside the application and library');
  return p;
}
async function publishTree(parent,folder,write,hooks={}) {
  parent=resolveChecked(parent,'dir');
  const dest=at(parent,logical(folder));
  check(!fs.existsSync(dest),'Destination already exists. Choose a new name or location.');
  const dir=fresh(path.join(parent,'.al-partial-'+id()));
  try {
    const result=await write(dir);
    hooks.signal?.throwIfAborted();
    check(!fs.existsSync(dest),'Destination appeared during export. Existing content was preserved.');
    resolveChecked(parent,'dir');resolveChecked(dir,'dir');
    await f.rename(dir,dest);
    return {dir:dest,...result};
  } catch(e) {
    e.message+=' No package was published. Partial files, if any, are in '+dir;
    throw e;
  }
}
class Blobs {
  constructor(root){this.root=root;this.base=path.join(root,'Objects')}
  path(digest) {
    check(typeof digest==='string'&&/^[0-9a-f]{64}$/.test(digest),'Invalid stored hash');
    return path.join(this.base,digest.slice(0,2),digest.slice(2));
  }
  async add(file,stage,expect=null,hooks={}) {
    const part=path.join(stage,id()+'.tmp');
    const stamp=await copyStable(file,part,expect,hooks);
    await this.seal(part,stamp,hooks);
    return stamp;
  }
  async seal(part,obj,hooks={}) {
    const dst=this.path(obj.hash);mkdir(path.dirname(dst));
    try{await f.link(part,dst)}
    catch(e){if(e.code!=='EEXIST')throw e;await verify(dst,obj,{signal:hooks.signal})}
    await f.unlink(part);
  }
  async manifest(doc,stage) {
    const encoded=Buffer.from(canon(doc),'utf8');
    const part=path.join(stage,id()+'.tmp');
    const seal={hash:hash(encoded),bytes:encoded.length};writeNew(part,encoded);await verify(part,seal);
    await this.seal(part,seal);return seal;
  }
}
module.exports={legacyLocations,fs,f,path,id,hash,canon,check,clock,key,name,logical,cleanName,inside,local,normal,resolveChecked,at,unique,mkdir,fresh,writeNew,stamp,digest,verify,enough,copyStable,walk,outside,publishTree,Blobs};

