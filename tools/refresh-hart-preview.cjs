'use strict';
// Narrow maintenance operation: attach the verified Hart House display to an
// existing matching catalogue without changing the original sealed revisions.
const assert=require('node:assert/strict');
const {Library}=require('../src/core/library.cjs');
const {fs,path,hash,stamp,verify,resolveChecked,inside}=require('../src/core/files.cjs');
const {discover}=require('../src/core/resolver.cjs');
const sourceHash='1919492ea12ee4fb79a68b3132d9ebc2fe857bd1043cd147188e15b9d8ce80c3';
const displayHash='11907b79ef91b4c0d37856b87feb9c4fda6d04a51b2d2d2c17e4cf0cee1f76fd';
const displayFile=path.resolve(__dirname,'../samples/hart-house/preview.glb');
async function refresh(root,expectedUuid){
  assert(root&&path.isAbsolute(root)&&expectedUuid,'Specify an absolute library path and expected library UUID.');
  root=resolveChecked(root,'dir');
  assert(!inside(path.resolve(__dirname,'..'),root),'Use a separate library, not the source tree.');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'library.json'),'utf8')).id,expectedUuid,'Unexpected library identity.');
  assert.equal(hash(fs.readFileSync(displayFile)),displayHash,'Display payload failed pinned checksum.');
  const info=await discover(displayFile);
  assert(info.info.playable&&info.info.validation?.errors===0&&info.info.validation?.warnings===0);
  assert.equal(info.info.textures,28);
  const lib=new Library(root);
  try{
    assert.equal(lib.uuid,expectedUuid);lib.writable();
    const assets=lib.many('SELECT id,name FROM assets WHERE name=?','Hart House');
    assert.equal(assets.length,1,'Expected exactly one Hart House.');
    const asset=assets[0],revs=lib.many('SELECT id,ext,seal FROM revisions WHERE asset=? ORDER BY seq',asset.id);
    const matching=[],preserved=[];
    for(const rev of revs){
      const detail=await lib.checkSeal(asset.id,rev.id),members=detail.members;
      const prior=members.find(m=>m.role==='preview'&&m.hash===sourceHash);
      if(!prior)continue;
      assert(['blend','fbx'].includes(rev.ext),'Unexpected Hart House revision type.');
      for(const m of members)await verify(lib.blobs.path(m.hash),m);
      const custom=[...lib.outputs(rev.id),...members].find(m=>m.role==='display');
      if(custom)assert.equal(custom.hash,displayHash,'A different custom display already exists; nothing replaced.');
      else matching.push(rev.id);
      preserved.push({rev:rev.id,seal:rev.seal,members:members.map(({role,hash})=>({role,hash}))});
    }
    assert(preserved.length>0,'No matching reviewed Hart House preview. Nothing changed.');
    if(matching.length){
      await lib.schedule('Preview','Hart House baked display',async h=>{
        const blob=await lib.blobs.add(displayFile,h.dir,stamp(displayFile),h);
        assert.equal(blob.hash,displayHash);
        const report={mode:'Baked display',sourcePreviewSHA256:sourceHash,proxy:info.info,
          limitation:'UV base colour only; original Blender shader, normal/bump and original files are unchanged.'};
        const result={message:'Hart House textured display attached. Original sealed revisions unchanged.',revisions:matching};
        h.check();lib.write('worker',{mode:report.mode,asset:asset.id,revisions:matching},()=>{
          for(const rev of matching){lib.registerOutput(rev,'display',blob,'glb',report);lib.receipt(rev,'display',report)}
          h.finish(result);
        });return result;
      });
    }
    for(const r of preserved){
      const after=await lib.checkSeal(asset.id,r.rev);
      assert.equal(after.revision.seal,r.seal);
      assert.deepEqual(after.members.map(({role,hash})=>({role,hash})),r.members);
      assert.equal(lib.outputs(r.rev).find(m=>m.role==='display').hash,displayHash);
    }
    const audit=[]; for(const item of preserved) audit.push(await lib.audit(asset.id,item.rev));
    assert(audit.every(r=>r.count===0),'Existing library audit reported problems.');
    return {asset:asset.id,matched:preserved.length,attached:matching.length,displayHash,preserved,audit};
  }finally{await lib.queue;lib.close()}
}
module.exports={refresh};
if(require.main===module){
  if(process.argv[2]!=='--apply'||process.argv.length!==5){console.error('Use --apply <absolute library root> <expected library UUID> after backing up and closing the app.');process.exitCode=1}
  else refresh(process.argv[3],process.argv[4]).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e.message);process.exitCode=1});
}