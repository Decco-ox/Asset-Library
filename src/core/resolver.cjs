'use strict';
const {fs,f,path,check,local,inside,logical,resolveChecked,normal,at,stamp,walk,unique}=require('./files.cjs');
const {inspectAsync}=require('./inspect.cjs');
const {checkGLTF}=require('./validate.cjs');
const models=new Set('blend glb gltf obj fbx stl ply dae abc bvh usd usda usdc usdz 3ds max ma mb c4d 3dm'.split(' '));
const images=new Set('png jpg jpeg webp bmp tif tiff exr hdr gif'.split(' '));
const webImages=new Set('png jpg jpeg webp bmp gif'.split(' '));
const scanFiles=new Set('blend glb gltf obj mtl fbx usd usda'.split(' '));
const ext=file=>path.extname(file).slice(1).toLowerCase()||'file';
const kind=file=>models.has(ext(file))?'model':images.has(ext(file))?'image':'file';
function safeLocal(root,owner,raw){
  check(typeof raw==='string'&&raw.length&&raw.length<=8192,'Missing or unsupported reference');
  check(!raw.includes('\0')&&!raw.includes('\uFFFD'),'Invalid name encoding');
  check(!path.win32.isAbsolute(raw)&&!path.posix.isAbsolute(raw)&&!/^[a-z][\w+.-]*:/i.test(raw)&&!raw.includes(':'),'External or absolute reference');
  const clean=raw.replace(/[\\/]/g,path.sep),p=path.resolve(path.dirname(owner),clean);
  check(inside(root,p)&&p!==root,'Reference is outside the selected root');
  logical(path.relative(root,p));return p;
}
async function variants(raw,root,owner,seq) {
  let source=raw.replace(/<UDIM>|<UVTILE>|#+/gi,'__TILE__');
  if(seq&&!source.includes('__TILE__'))source=source.replace(/\d+(?=\.[^.]*$)/,'__TILE__');
  if(!source.includes('__TILE__'))return null;
  const reference=safeLocal(root,owner,source),dir=resolveChecked(path.dirname(reference),'dir');
  const pattern=path.basename(reference).split('__TILE__').map(s=>s.replace(/[.*+?^$()|[\]\\{}]/g,'\\$&')).join('(?:\\d+|u\\d+_v\\d+)');
  const re=new RegExp('^'+pattern+'$','i');
  return (await f.readdir(dir)).filter(s=>re.test(s)).sort().map(s=>path.join(dir,s));
}
async function discover(file,options={},hooks={}){
  const entry=resolveChecked(local(file),'file');
  const root=resolveChecked(options.root||path.dirname(entry),'dir');
  check(inside(root,entry),'The entry file must be within the approved package folder');
  const protectedRoots=(options.protected||[]).filter(Boolean);
  const validate=p=>{
    check(inside(root,p)&&!protectedRoots.some(r=>inside(r,p)),'Library and application files cannot be imported in place');
    return resolveChecked(p,'file');
  };
  const entryRel=logical(path.relative(root,entry));
  const seen=new Map(),pending=[],edges=[],issues=new Set(),data={};
  const push=(src,role)=>{
    src=validate(src);
    const rel=logical(path.relative(root,src)),n=normal(rel);
    if(seen.has(n)){check(seen.get(n).rel===rel,'Case or Unicode collision: '+rel);return seen.get(n)}
    const item={src,rel,...stamp(src),role};
    check(seen.size<50000,'Package exceeds the file-count limit');
    seen.set(n,item);
    if(role==='entry'||role==='dependency'&&scanFiles.has(ext(src)))pending.push(item);
    return item;
  };
  push(entry,'entry');
  const issue=s=>{if(issues.size<500)issues.add(String(s).slice(0,800))};
  for(let index=0;index<pending.length;index++){
    check(index<1000,'Nested package inspection limit reached. Import a smaller package.');
    hooks.signal?.throwIfAborted();
    const owner=pending[index];
    let report;
    try{report=await inspectAsync(owner.src,hooks)}
    catch(e){hooks.signal?.throwIfAborted();report={issues:[e.message],info:{invalid:true},refs:[]}}
    if(!index)Object.assign(data,report.info);
    else if(ext(owner.src)==='mtl'){
      data.materialList=[...data.materialList||[],...(report.info.materialList||[])].slice(0,1000);data.materials=data.materialList.length;
    }
    for(const msg of report.issues)issue(owner.rel+': '+msg);
    for(const ref of report.refs){
      check(edges.length<50000,'Too many dependency edges');
      const edge={from:owner.rel,ref:ref.ref,kind:ref.kind};
      if(ref.embedded){edges.push({...edge,state:'embedded'});continue}
      const resolveOne=(p,extra='')=>{
        const item=push(p,'dependency');
        if(ref.expected!=null&&ref.expected!==item.bytes)throw Error('Dependency byte length does not match reference');
        edges.push({...edge,resolved:item.rel,state:'resolved',detail:extra});
      };
      try{
        const raw=ref.relative??ref.ref;
        const matches=await variants(raw,root,owner.src,ref.sequence);
        if(matches){
          check(matches.length,'No sequence frames or tiles found');
          for(const v of matches)resolveOne(v,'Sequence or tiled image');
          issue(owner.rel+': review expected sequence or tile range');continue;
        }
        if(ref.sequence)issue(owner.rel+': unresolved sequence pattern');
        const candidate=safeLocal(root,owner.src,raw);
        resolveChecked(candidate,null,true);
        if(ref.candidates?.length>1){
          if(fs.existsSync(candidate)){
            if(ref.candidates.every(t=>{try{return fs.existsSync(resolveChecked(safeLocal(root,owner.src,t),'file'))}catch{return false}}))
              throw Error('Multiple matching MTL interpretations. Select the full package for review.');
            resolveOne(candidate);continue;
          }
          for(const alt of ref.candidates){
            try{resolveOne(safeLocal(root,owner.src,alt),'Multiple material libraries')}
            catch(e){edges.push({...edge,ref:alt,state:'missing',detail:e.message});issue(owner.rel+': '+alt+' was not captured')}
          }
          continue;
        }
        if(ref.folder){
          const items=await walk(candidate,{signal:hooks.signal});
          check(items.length,'No cache members found');
          for(const v of items)resolveOne(v.src,'Cache folder');issue('Check cache completeness in the host.');
        }else resolveOne(candidate);
      }catch(e){
        const state=/outside|External|junction|absolute|unsafe|cannot be imported/i.test(e.message)?'blocked':'missing';
        edges.push({...edge,state,detail:e.message.slice(0,512)});
        issue(owner.rel+' → '+ref.ref+': '+(state==='blocked'?'outside the approved package':'unresolved or ambiguous'));
      }
    }
  }
  if(options.whole){
    check(!protectedRoots.some(x=>inside(root,x)||inside(x,root)),'Choose a project folder separate from application and library data');
    check(root!==path.parse(root).root,'Select a project folder, not a whole drive');
    for(const m of await walk(root,{signal:hooks.signal}))push(m.src,'companion');
  }
  const files=Array.from(seen.values()).sort((a,b)=>a.rel<b.rel?-1:a.rel>b.rel?1:0);
  unique(files.map(m=>m.rel));
  const unresolved=edges.filter(e=>['missing','blocked'].includes(e.state));
  if(['gltf','glb'].includes(ext(entry))&&!data.invalid&&!unresolved.length){
    const validation=await checkGLTF(entry,files,edges,hooks);
    data.validation=validation;
    if(validation.errors){
      issue('Khronos validator found '+validation.errors+' error(s). Review the file report.');
      data.playable=false;data.invalid=true;
    }else if(validation.skipped)issue(validation.skipped);
    if(data.weightChannels>4)issue('The source has more than four weight channels. Some viewers use only the first four.');
  }
  const state=unresolved.length?'incomplete':issues.size?'unknown':edges.length&&edges.every(e=>e.state==='embedded')?'embedded':'complete';
  return {entry:entryRel,root,files,edges,issues:[...issues],state,info:data,whole:!!options.whole,
    bytes:files.reduce((n,i)=>n+i.bytes,0),kind:kind(entry),ext:ext(entry)};
}
async function recheck(plan,hooks={}){
  if(plan.whole){
    const now=await walk(plan.root,{signal:hooks.signal});
    check(now.length===plan.files.length&&now.every((v,i)=>v.rel===plan.files[i].rel),'Package contents changed during import');
  }
  for(const item of plan.files){
    hooks.signal?.throwIfAborted();
    check(stamp(resolveChecked(item.src,'file')).mark===item.mark,'File changed after discovery: '+item.rel);
  }
}
async function candidates(paths,mode='files',hooks={}){
  check(Array.isArray(paths)&&paths.length>0&&paths.length<=50000,'Select one or more files');
  const entries=new Map();
  for(const arg of paths){
    const p=resolveChecked(arg);
    if(fs.statSync(p).isDirectory()){
      check(p!==path.parse(p).root,'Pick a project folder, not a drive');
      const contents=await walk(p,{signal:hooks.signal});
      const primary=contents.filter(e=>kind(e.src)==='model');
      const chosen=mode==='all'||!primary.length?contents:primary;
      for(const m of chosen)entries.set(m.src,{file:m.src,root:p});
    }else entries.set(p,{file:p,root:path.dirname(p)});
  }
  check(entries.size>0,'No files found');check(entries.size<=50000,'Too many entries');
  return [...entries.values()];
}
module.exports={ext,kind,models,images,webImages,discover,candidates,recheck,safeLocal};

