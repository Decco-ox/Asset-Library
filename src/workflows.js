import {findSimilar} from './visual.js'
import {forgetCard} from './preview.js'
import {compareVersions} from './compare.js'
import {$,html,icon,button,field,select,check,options,pair,size,number,date,media,call,safe,toast,menu,dialog,confirmAction,report,showError,announce} from './dom.js'
export function workflows(ctx){
const {s,reload,navigate,archive,star,chooseAll,sidebar,query,folderOptions,pathOf,persist,inspect,tab}=ctx
const pointer=()=>({id:s.id,rev:s.rev})
const details=()=>{if(!s.detail)throw Error('Select an asset first');return s.detail}
function done(result){
  if(result?.message)toast(result.message,result.token?[['Show in Explorer',()=>call('reveal',{token:result.token})]]:[])
}
async function update(){await reload({keep:true,scroll:true})}
async function viewResult(res){
  if(!res?.id)return
  const d=await call('detail',{id:res.id,rev:res.rev})
  await navigate({scope:d.asset.archive?'archived':'all',sort:'updated'},{id:res.id,rev:res.rev,meta:true,pinned:true,reveal:true})
  if(res.branch)tab('history')
}
async function edit(action,value,targets=chooseAll()){
  const result=await call('edit',{action,value,items:targets})
  await update()
  return result
}
function folder(parent,cur=null){
  dialog({title:cur?'Rename category':parent?'New subcategory':'New category',body:field('name','Category name',cur?.name||'','text','required maxlength="160"'),ok:cur?'Save':'Create',submit:async v=>{
    const r=await call('organise',{action:cur?'renameFolder':'folder',parent,id:cur?.id,name:v.name})
    if(parent)s.open.add(parent)
    await update();toast('Category saved.')
  }})
}
function folderMenu(target,id){
  const t=s.meta.folders.find(i=>i.id===id)
  menu(target,[t.name,['New subcategory','folder-plus',()=>folder(id)],['Rename','pencil',()=>folder(t.parent,t)],
    ['Move category','folder',()=>dialog({title:'Move '+t.name,body:select('parent','New parent',[['','Top level'],...folderOptions().filter(i=>i[0]&&i[0]!==id)],t.parent),ok:'Move',submit:async v=>{await call('organise',{action:'moveFolder',id,parent:v.parent});await update()}})],
    ['Remove empty category','x',()=>confirmAction('Remove empty category?',t.name+' can only be removed when it contains no assets or subcategories.','Remove',async()=>{await call('organise',{action:'removeFolder',id});await navigate({},{meta:true})})]])
}
async function moveDrop(data,folder){
  if(data.dir)await call('organise',{action:'moveFolder',id:data.dir,parent:folder})
  else await call('edit',{action:'move',items:data.items,value:folder})
  await update();toast('Moved to '+(pathOf(folder)||'the library root')+'.')
}
function setDialog(add=false){
  const items=chooseAll()
  dialog({title:'New collection',body:field('name','Collection name','','text','required maxlength="160"'),ok:'Create',submit:async v=>{
    const {id}=await call('organise',{action:'newSet',name:v.name})
    if(add)await call('edit',{action:'collect',items,value:id})
    await update()
  }})
}
function removeSet(id,isSet){
  confirmAction('Remove '+(isSet?'collection':'saved search')+'?','All assets and their files will be kept.','Remove',async()=>{
    await call('organise',{action:isSet?'removeSet':'removeSearch',id});await navigate({},{meta:true})
  })
}
function collections(){
  const d=details()
  if(!s.meta.sets.length)return setDialog(true)
  const items=chooseAll()
  dialog({title:'Collections',body:select('collection','Choose collection',s.meta.sets.map(o=>[o.id,o.name+(d.sets.includes(o.id)?' · already included':'')]))+select('op','Action',[['add','Add selection'],['remove','Remove selection from collection']]),
    extra:button('new','New collection','plus'),ok:'Apply',setup:(form,close)=>{form.querySelector('[data-act=new]').onclick=()=>{close();setDialog(true)}},
    submit:async v=>{await call('edit',{action:'collect',items,value:v.collection,remove:v.op==='remove'});await update();toast('Collection updated.')}
  })
}
function metadata(){
  const a=details().asset,b=a.attributes
  const fieldNames=[['author','Author'],['licence','Licence'],['source','Source or URL'],['owner','Owner'],['application','Source application'],['review','Review status'],['project','Project'],['units','Units'],['acquired','Acquired'],['proof','Licence record location']]
  const extra=fieldNames.map(([k,label])=>field(k,label,b[k]||'')).join('')
  const body=field('name','Name',a.name,'text','required maxlength="256"')+field('tags','Tags, separated by commas',a.tags)+field('description','Description',b.description||'')+`<label class="field">Notes<textarea name="notes" rows="5" maxlength="100000">${html(a.notes)}</textarea></label>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">${extra}</div>`
  const key='al2.'+s.meta.uuid+'.draft.'+a.id
  let draft;try{draft=JSON.parse(localStorage.getItem(key))}catch{}
  const hint=draft?'<div class="notice" id="recoveryNote">An unsaved draft from '+html(date(draft.at))+' is available. '+button('recover','Use draft','restore','link')+button('discard','Discard draft','x','link')+'</div>':''
  const forget=()=>{try{localStorage.removeItem(key)}catch{}}
  dialog({title:'Edit asset details',body:hint+body,wide:true,ok:'Save changes',extra:'<span class="muted grow" id="draftStatus"></span>',setup:form=>{
    const save=()=>{try{localStorage.setItem(key,JSON.stringify({at:new Date().toISOString(),fields:Object.fromEntries(new FormData(form))}));$('draftStatus').textContent='Draft saved locally'}catch{$('draftStatus').textContent='Draft storage unavailable'}}
    form.oninput=save
    if(draft){
      form.querySelector('[data-act=recover]').onclick=()=>{for(const [k,val] of Object.entries(draft.fields)){const el=form.elements.namedItem(k);if(el)el.value=val}$('recoveryNote').remove();save()}
      form.querySelector('[data-act=discard]').onclick=()=>{$('recoveryNote').remove();forget();$('draftStatus').textContent='Draft discarded'}
    }
  },submit:async v=>{
    const {name,notes,tags,...attributes}=v
    await edit('metadata',{name,notes,tags,attributes},[{id:a.id,generation:a.generation}]);forget();toast('Details saved.')
  }})
}
function filters(){
  const f=s.filter
  const body=`<div class="row">${select('type','File format',[['','All formats'],...s.meta.types.map(e=>[e,e.toUpperCase()])],f.type)}
    ${select('kind','Type',[['','All types'],['model','3D model'],['image','Image'],['file','Other file']],f.kind)}</div>
    ${select('filter','Show',[['','Everything'],['attention','Needs review'],['missing','Missing dependencies'],['unknown','Unverified dependencies'],['complete','Known references checked'],['issues','File integrity problems'],['history','Multiple versions'],['rigged','Rigged'],['animated','Animated'],['tagged','Tagged']],f.filter)}
    <div class="row">${field('tag','Tag',f.tag)}${field('author','Author',f.author)}</div>
    <div class="row">${field('licence','Licence',f.licence)}${field('application','Source application',f.application)}</div>
    <div class="row">${field('review','Review status',f.review)}${field('triangles','Maximum triangles',f.triangles,'number','min="1"')}</div>
    ${field('preset','Save search as (optional)','','text','placeholder="Name for the sidebar"')}`
  dialog({title:'Search filters',body,ok:'Apply filters',extra:button('clear','Reset'),setup:(form,close)=>form.querySelector('[data-act=clear]').onclick=safe(async()=>{close();s.filter={};await reload({meta:false})}),
    submit:async values=>{
      const {preset,...filter}=values;s.filter=filter
      if(preset.trim())await call('organise',{action:'saveSearch',name:preset,query:{filter,query:$('search').value,sort:s.sort,scope:s.scope,folder:s.folder,set:s.set,view:s.view}})
      await reload({meta:!!preset})
    }})
}
function importMenu(target){
  menu(target,[['Choose files...','import',()=>pick('files')],['Scan a folder for models...','folder',()=>pick('folder')],['Import a project with all files...','folder-plus',()=>pick('package')],['Review every file in a folder...','layers',()=>pick('all')]])
}
const drop=async(files,folder)=>{
  const r=await window.library.drop(files)
  if(!r.ok)throw Error(r.message)
  return review(r.value,folder)
}
async function pick(mode,base=null){
  const found=await call('pick',{mode})
  if(found?.length)review(found,s.folder,base)
}
function review(list,folder,base){
  if(!list||!list.length)return
  const valid=list.filter(t=>t.ticket)
  if(!valid.length)return report('Nothing to import','All selected entries need attention.',list)
  if(base&&valid.length!==1){
    call('cancelReview',{tickets:valid.map(t=>t.ticket)})
    throw Error('Select one entry file for a new revision.')
  }
  const incomplete=valid.some(i=>i.state==='incomplete')
  const rows=list.map((item,i)=>{
    const duplicate=item.duplicates?.[0]
    const controls=duplicate&&!base?select('duplicate'+i,'Duplicate found · '+duplicate.name+' · r'+duplicate.seq+(duplicate.archive?' (archived)':''),[
      ['skip','Skip this duplicate'],...(!duplicate.archive?[['reuse','Show existing asset']]:[]),['separate','Keep as a separate asset'],['version','Add a version to the existing asset']
    ]):''
    return `<article class="reviewItem"><div class="row between"><span class="name">${html(item.entry)}</span><small>${item.error?'':size(item.bytes)}</small></div>
      ${item.error?`<p class="bad">${html(item.error)}</p>`:`<p class="muted">${item.count} file${item.count===1?'':'s'} · ${html(item.state)}${item.edges?.length?' · '+item.edges.length+(item.edges.length===1?' reference shown':' references shown'):''}</p>`}
      ${item.issues?.length?`<details open><summary class="warn">${item.issues.length} check${item.issues.length===1?'':'s'} to review</summary><p>${item.issues.slice(0,7).map(html).join('<br>')}</p></details>`:''}
      ${controls}</article>`
  }).join('')
  const body=`<p>${base?'Add a child of revision '+base.seq+' to '+html(base.name)+'. The parent stays recoverable.':'The library will copy and verify the selected files. Source files stay where they are.'}</p>
    ${base?field('label','Version label',base.repair?'Repaired package':'New version','text','required'):select('folder','Category',folderOptions(),folder)}
    <div class="reviewList">${rows}</div>
    ${incomplete?`<div class="notice">Some files are missing. Use a project folder to include references outside the model folder, or store only the captured files.</div>${check('incomplete','Allow incomplete packages and keep the warnings') }`:''}
    ${s.meta.tools?check('previews','Build missing 3D previews with the restricted Blender worker',true):''}`
  let accepted=false
  dialog({title:base?'Review new version':'Review import · '+valid.length+' item'+(valid.length>1?'s':''),wide:true,body,ok:'Import',
    afterClose:()=>{if(!accepted)call('cancelReview',{tickets:valid.map(t=>t.ticket)}).catch(()=>{})},
    submit:async(v,form,close)=>{
      const items=[]
      for(const [i,t] of list.entries()){
        if(!t.ticket||v['duplicate'+i]==='skip')continue
        const duplicate=v['duplicate'+i],target=base||(duplicate==='version'?{id:t.duplicates[0].id,rev:t.duplicates[0].revision}:null)
        items.push({ticket:t.ticket,label:v.label||(target?'New version':'Original'),name:t.name,duplicate,asset:target?.id,base:target?.rev})
      }
      if(!items.length){toast('No duplicates imported.');return}
      if(incomplete&&!v.incomplete)throw Error('Review the missing files and confirm storage, or cancel and choose a larger project root.')
      accepted=true;close()
      const results=await call('accept',{items,folder:v.folder,acceptIncomplete:!!v.incomplete,buildPreviews:!!v.previews})
      const failed=results.filter(o=>o.error||o.duplicates),added=results.filter(o=>o.id)
      if(added.length)await viewResult(added.at(-1))
      if(failed.length)return report('Import results',added.length+' entries selected or stored. '+failed.length+' need attention.',results)
      toast(added.length===1?added[0].message:added.length+' assets reviewed and stored.')
    }})
}
async function exportOriginal(id,rev,incomplete){
  const run=async()=>done(await call('export',{id,rev,acceptIncomplete:incomplete}))
  if(incomplete)return confirmAction('Export an incomplete package?','Every captured file will be verified. Missing references will be listed in the separate receipt.','Export captured files',run)
  await run()
}
const needsTangents=r=>r?.ext==='glb'&&r.info.validation?.messages?.some(x=>x.code==='MESH_PRIMITIVE_GENERATED_TANGENT_SPACE')
async function prepareTangents(batch=false){
  const items=batch?await call('tangents',{list:true}):[{...pointer(),name:details().asset.name,seq:details().revision.seq}]
  if(!items.length)return toast('No active GLBs need a new tangent copy.')
  const body=`<p>Each new GLB keeps the original package and current version in place. The copy adds explicit tangents for normal maps. UV seams may need extra vertices. Other warnings, including rig hierarchy, stay visible.</p>
    ${batch?'<p class="muted">Up to 250 active assets per batch. Remove any you want to skip.</p>':''}
    <div class="pick-list">${items.map((r,i)=>check('use'+i,r.name+' · r'+r.seq,true)).join('')}</div>`
  dialog({title:batch?'Prepare compatible GLBs':'Add a GLB compatibility version',body,ok:'Prepare copies',submit:async(v,f,close)=>{
    const selected=items.filter((_,i)=>v['use'+i]);if(!selected.length)throw Error('Choose at least one version.')
    close()
    const saved=[],issues=[]
    for(const item of selected){
      try{saved.push(await call('tangents',{id:item.id,rev:item.rev}))}
      catch(err){issues.push(item.name+' · '+err.message);if(/cancel/i.test(err.message))break}
    }
    if(!batch&&saved.length){await viewResult(saved[0]);return toast(saved[0].message)}
    await update()
    report('Compatibility copies',saved.length+' of '+selected.length+' checked. Originals and current revisions are unchanged.',[...saved.map(x=>items.find(i=>i.id===x.id).name+' · r'+x.seq+(x.reused?' · already available':' · saved')), ...issues].join('\n'))
  }})
}
function exportMenu(target){
  const {asset:a,revision:r}=details()
  const reference=s.detail.history.find(t=>!t.generated&&t.ext==='blend')
  menu(target,['Revision '+r.seq+' · '+r.ext.toUpperCase(),
    [r.recipe.generated?'Export selected package...':'Export original...','export',()=>exportOriginal(a.id,r.id,r.state==='incomplete')],
    needsTangents(r)&&['GLB with tangents…','layers',()=>prepareTangents()],
    reference&&reference.id!==r.id&&['Select native BLEND · r'+reference.seq,'history',()=>inspect(a.id,reference.id,'history')],
    ['Show verified copy','folder',()=>openWorking(false,true)],['Prepare file drag','external-link',()=>prepare('file','import')],
    ...(r.kind==='model'&&s.meta.tools?[null,'Create a separate revision',['Convert to FBX...','layers',()=>studio('FBX')],['Convert to GLB...','box',()=>studio('GLB')]]:[])])
}
async function openWorking(edit=false,reveal=false){
  const v=pointer(),result=await call('open',{...v,edit,reveal})
  if(result){done(result);if(v.rev===s.rev)await inspect(v.id,v.rev)}
}
function compare(){return compareVersions(details(),inspect,s.meta.tools)}
function renderMaterial(){
  const d=details(),r=d.revision,a=d.asset
  const custom=[...d.outputs,...d.members].some(m=>m.role==='display')
  const body=`<p>${html(a.name)} · r${r.seq} · ${html(r.ext.toUpperCase())}</p>
    <p>Render a transparent still from a verified copy in Blender Cycles. The worker uses a separate studio camera and lights. ${r.ext==='blend'?'This uses the native Blender material graphs.':'Materials are limited to what Blender can import from this format.'}</p>
    <div class="row">${select('size','Image size',[[512,'512 × 512'],[768,'768 × 768'],[1024,'1024 × 1024']],768)}
     ${select('samples','Quality',[[6,'Quick · 6 samples'],[12,'Standard · 12 samples'],[32,'Fine · 32 samples']],12)}</div>
    <div class="row">${select('angle','Camera',['Three-quarter','Front','High'],'Three-quarter')}${select('light','Lighting',['Neutral','Warm'],'Neutral')}</div>
    ${field('strength','Light intensity','1','number','min="0.2" max="2.5" step="0.1" required')}
    ${check('useAsCard','Use this render as the library card',!custom)}
    <p class="muted">The saved thumbnail stays available. Each render is backed up separately. Check the result if the source uses external shaders, add-ons or linked libraries.</p>`
  dialog({title:'Blender material preview',body,ok:'Render still',submit:async(v,form,close)=>{
    close()
    const out=await call('studio',{mode:'Render',asset:a.id,rev:r.id,options:{angle:v.angle,light:v.light,size:Number(v.size),samples:Number(v.samples),strength:Number(v.strength),useAsCard:!!v.useAsCard}})
    forgetCard(r.id)
    if(s.rev===r.id){await reload({keep:true,scroll:true,rev:r.id,id:a.id});await inspect(a.id,r.id,'materials')}
    toast(out.message)
  }})
}
function studioMenu(target){
  const model=s.detail?.revision.kind==='model'
  menu(target,[['Create a model','box',()=>studio('Primitive'),s.meta.tools],['Create an effect','sparkles',()=>studio('Effect'),s.meta.tools],null,
    ['Edit a working copy','pencil',()=>openWorking(true),model],['Inspect in Blender','scan-line',()=>runStudio('Inspect'),model&&s.meta.tools],
    ['Build 3D preview','eye',()=>runStudio('Preview'),model&&s.meta.tools],['Build preview detail levels','layers',()=>runStudio('PreviewLevels'),model&&s.meta.tools],['Blender material preview…','swatch-book',renderMaterial,model&&s.meta.tools],['Prepare compatible GLBs…','layers',()=>prepareTangents(true)],null,
    ...[['Master','Blender master','layers'],['Optimise','Optimise mesh','triangle-right'],['Material','Material variation','paintbrush'],['Physics','Rigid body','box'],['Rig','Generate starter rig','bone'],['Animation','Animation','play']].map(([mode,label,g])=>[label,g,()=>studio(mode),model&&s.meta.tools])])
}
async function runStudio(mode,opts={},base=s.detail){
  if(!s.meta.tools)throw Error('The optional Blender runtime is missing. Original export is available.')
  const create=['Primitive','Effect'].includes(mode)
  const r=base?.revision,asset=base?.asset
  let texture
  if(opts.texture){const v=JSON.parse(opts.texture);texture={id:v.id,rev:v.rev}}
  const params={asset:asset?.id,rev:r?.id,mode,options:{...opts,applyAll:!!opts.applyAll},folder:opts.folder||s.folder,name:opts.name,label:opts.label,texture}
  try{
    const value=await call('studio',params)
    if(['Inspect','Preview','PreviewLevels'].includes(mode)){
      if(s.rev===r.id)await inspect(asset.id,r.id)
      if(mode==='Inspect')return report('Blender readback',asset.name+' · revision '+r.seq+' · '+value.report.blender+'. This is an inspection of the staged file.',value.report)
      return toast(value.message)
    }
    await viewResult(value);toast(value.message)
  }catch(e){if(!create&&r?.id===s.rev)await inspect(asset.id,r.id,'history');throw e}
}
async function studio(mode){
  const base=s.detail,create=['Primitive','Effect'].includes(mode)
  if(!create)details()
  const r=base?.revision
  const titles={Primitive:'Create a model',Effect:'Create an effect',Rig:'Generate a starter rig',Optimise:'Optimise mesh',Animation:'Create animation',Master:'Create Blender master',Material:'Material variation',Physics:'Add rigid body',FBX:'Convert to FBX',GLB:'Convert to GLB'}
  let body=create?field('name','Asset name',mode==='Primitive'?'New model':'New effect','text','required')+select('folder','Category',folderOptions(),s.folder):
    `<div class="hint">${html(base.asset.name)} · revision ${r.seq} · ${html(r.entry)}<br>A new revision will be created. The current file will stay in place.</div>`
  const slider=(k,label,initial,low=0,high=1)=>field(k,label,initial,'number',`min="${low}" max="${high}" step="any" required`)
  if(!create)body+=field('label','Version label',mode,'text','required')
  if(mode==='Primitive')body+=select('kind','Shape',['Cube','Sphere','Plane','Cylinder'])
  if(mode==='Effect')body+=select('kind','Effect',['Water','Waterfall','Fire','Smoke','Rain','Snow','Mist'])+slider('count','Particles for mesh effects',52,1,300)+'<p class="muted">Editable mesh loops. These effects do not simulate fluids or generate Niagara systems.</p>'
  if(['GLB','FBX'].includes(mode))body+='<p class="notice">Exchange formats can bake or reduce materials, modifiers, hierarchies, skin weights and clips. Blender will reopen the result and record differences. Review the new version before use.</p>'
  if(mode==='Optimise')body+=slider('ratio','Fraction of triangles to retain',.6,.01,1)+'<p class="notice">Changes topology and can affect UVs. Disabled on skinned meshes and shape keys.</p>'
  if(mode==='Rig')body+=select('rig','Layout',['Biped','Quadruped'])+slider('hip','Hip height',.5,.1,.9)+slider('slope','Arm drop',.1,0,.6)+'<p class="notice">Starter weights for a centred, upright mesh. Review the deformation in Blender.</p>'
  if(mode==='Animation')body+=select('clip','Motion',['Idle','Walk','Nod',...(r.info.actions||[]).map(t=>'Action / '+t)])+'<p class="muted">Procedural motion requires a Library Rig. Existing actions use their native bindings.</p>'
  if(mode==='Physics')body+=select('body','Body type',['ACTIVE','PASSIVE'])+select('shape','Collision',['BOX','CONVEX_HULL','SPHERE','MESH','CAPSULE','CYLINDER'])+slider('mass','Mass (kg)',1,.01,100000)+slider('friction','Friction',.5)
  if(mode==='Material'){
    const images=await call('browse',{kind:'image',limit:300,sort:'name'})
    const names=base.receipts.find(t=>t.role==='inspect')?.report.info.meshNames||r.info.meshNames||[]
    body+=select('object','Target mesh',[['','Only mesh in scene'],...names])+slider('slot','Material slot (zero based)',0,0,9999)+check('applyAll','Apply this slot to every mesh when no mesh is selected')+
      field('color','Base colour','#b58151','color')+select('texture','Optional base-colour texture',[['','No texture'],...images.rows.map(t=>[JSON.stringify({id:t.id,rev:t.current}),t.name])])+
      `<div class="row">${slider('rough','Roughness',.45)}${slider('metal','Metallic',0)}</div><p class="muted">Use Inspect in Blender first to populate mesh names. Texture assignment requires a UV layer.</p>`
  }
  dialog({title:titles[mode],body,ok:create?'Create asset':'Create revision',submit:async(v,form,close)=>{close();await runStudio(mode,v,base)}})
}
let prepared
function dragReady(row){
  if(!prepared||prepared.id!==row.id||prepared.rev!==s.rev||prepared.expiry<Date.now())return false
  window.library.startDrag(prepared.token);prepared=null;return true
}
function unrealDrag(){
  const d=details(),r=d.revision
  const supported=['fbx','glb','obj','png','jpg','jpeg']
  const choices=d.history.filter(v=>supported.includes(v.ext)&&v.state!=='incomplete')
  const choice=choices.find(v=>v.id===r.id)||choices[0]
  if(!choice){
    return dialog({title:'Drag into Unreal',body:'<p>Choose a static FBX, GLB, OBJ, PNG or JPEG. The native scene is retained. You can create a separate exchange version for a model in Studio.</p>',ok:r.kind==='model'&&s.meta.tools?'Create FBX…':null,cancel:'Close',submit:async(v,f,close)=>{close();return studio('FBX')}})
  }
  const versions=choices.map(v=>[v.id,'r'+v.seq+' · '+v.ext.toUpperCase()+' · '+v.label+(v.id===d.asset.current?' · Current':'')])
  dialog({title:'Drag into Unreal',body:`<p>${html(d.asset.name)} · Verified file copy</p>${select('revision','Exchange version or texture',versions,choice.id)}
    <p>Drag the prepared tile into an empty Content Browser folder in Unreal. Check import options, scale and materials before saving.</p>
    <p class="muted">Uses the editor’s file importer. Animation and skeletal assets need a manual import. For placement or a confirmed receipt use Prepare Unreal transfer.</p>`,
    ok:'Prepare drag',submit:async(v,f,close)=>{
      close()
      if(s.id!==d.asset.id)throw Error('The selection changed. Prepare the drag again.')
      if(v.revision!==s.rev)await inspect(d.asset.id,v.revision,'history')
      return prepare('unreal-drag','import')
    }})
}
async function prepare(target,operation,opts={}){
  const {asset:a,revision:r}=details(),v=pointer()
  const value=await call('handoff',{...v,target,operation,...opts})
  if(!value)return
  prepared=target==='unreal'?null:{...v,token:value.token,expiry:value.expires||Date.now()+890000}
  const blender=target==='blender',ue=target==='unreal',drop=target==='unreal-drag'
  const message=drop?'Drag this tile into the Unreal Content Browser. The library keeps the verified file and any captured companions together. This action does not report success back to the library.':blender?'Drag the tile into the 3D viewport of the library Blender session, or use its File menu to accept the latest transfer.':ue?'Use Tools → Asset Library 2 in the paired Unreal project. Check the import report before saving.':'Drag the copy to another application or reveal it to access the complete folder. The stored original stays protected.'
  const body=`<p>${html(message)}</p><div class="${ue?'hint':'draggable'}" id="transfer" draggable="${!ue}">${icon(ue?'link':'grip-vertical')}<div><strong>${html(a.name)} · revision ${r.seq}</strong><br>${html(r.entry)} · ${drop?'Drag to Unreal':html(operation)}</div></div>
  <p class="muted">${html(value.message)}${value.expires?' Expires '+date(value.expires)+'.':''}</p>
  ${blender?button('launch','Open Blender session','external-link'):''}${!ue?button('reveal','Show in Explorer','folder'):''}`
  dialog({title:'Transfer ready',body,cancel:'Close',ok:null,setup:(form,close)=>{
    const tile=form.querySelector('#transfer'),show=form.querySelector('[data-act=reveal]')
    if(show)show.onclick=safe(()=>call('reveal',{token:value.token}))
    tile.ondragstart=e=>{
      e.preventDefault()
      if(!tile.draggable)return
      window.library.startDrag(value.token);prepared=null
      if(drop){
        tile.draggable=false;tile.className='hint'
        tile.textContent='Drag started. Check the result in Unreal, or prepare a fresh copy to try again.'
        show.innerHTML=icon('restore')+' Prepare another copy'
        show.onclick=safe(async()=>{
          if(pointer().id!==v.id||pointer().rev!==v.rev)throw Error('Select this revision again before preparing another copy.')
          close();await prepare(target,operation,opts)
        })
      }
    }
    const b=form.querySelector('[data-act=launch]');if(b)b.onclick=safe(async()=>done(await call('launchBlender')))
  }})
  await inspect(v.id,v.rev)
}
function setupHandoff(target){
  const d=details(),r=d.revision,blender=target==='blender'
  const op=r.kind==='image'?'texture':blender&&r.ext==='blend'?'append':'import'
  const names=d.receipts.find(t=>t.role==='inspect')?.report.info.collectionNames||r.info.collectionNames||[]
  let body=`<div class="hint">${html(d.asset.name)} · revision ${r.seq} · ${html(r.entry)}<br>Send the selected file and its companions. The preview is excluded.</div>`
  if(op==='texture')body+=select('operation','Operation',[['texture','Apply base colour to selected slot']])+field('slot','Material slot (zero based)',0,'number','min="0" max="255" step="1"')+'<p class="notice">This changes the chosen slot on the selected mesh in the editor. Review the target and its UVs first.</p>'
  else if(op==='append')body+=select('operation','Operation',[['append','Append collection'],['link','Link a pinned collection']])+select('collection','Collection',[['','Top-level collections'],...names])+'<p class="muted">Inspect in Blender for individual collection names. Open original for a complete editable scene.</p>'
  else body+=select('operation','Operation',blender?[['import','Import selected revision']]:[['import','Import in Content Browser'],['place','Import and place static mesh']])
  if(blender&&op!=='texture')body+=check('atCursor','Place at the 3D cursor or drop position')
  if(blender&&op==='append')body+=check('lighting','Include cameras and lights when appending. Links include the full collection.',true)
  if(blender&&op==='texture')body+=field('uv','UV map (leave blank for active map)')+select('colour','Colour space',['sRGB','Non-Color'],'sRGB')
  if(!blender)body+='<p class="muted">Choose a paired project. The request is valid once for 15 minutes. Static assets and texture placement are available for review.</p>'
  dialog({title:blender?'Send to Blender':'Prepare Unreal transfer',body,ok:'Prepare',submit:async(v,form,close)=>{close();await prepare(target,v.operation,{collection:v.collection,atCursor:!!v.atCursor,slot:Number(v.slot||0),includeLighting:!!v.lighting,uv:v.uv||'',colour:v.colour})}})
}
let inboxCount=0,lastInbox=''
async function checkInbox(notify=false){
  const pending=await call('publication',{action:'list'})
  const key=pending.map(x=>x.id).join('|')
  inboxCount=pending.length
  const btn=$('apps')
  btn.classList.toggle('has-publication',!!inboxCount)
  btn.title=inboxCount?'Integrations · '+inboxCount+' in Blender inbox':'Integrations'
  btn.setAttribute('aria-label',btn.title)
  if(notify&&key&&lastInbox!==key)toast(inboxCount+' Blender publication'+(inboxCount===1?'':'s')+' awaiting review.',[['Open inbox',blenderInbox]])
  lastInbox=key;return pending
}
async function reviewPublication(publication){
  const x=await call('publication',{action:'review',publication}),d=s.detail
  const body=`<dl>${pair('Source',x.source)}${pair('Native scene',x.entry)}${pair('Package',x.count+' files · '+size(x.bytes))}${pair('Objects',x.objects)}${pair('Materials',x.materials)}${pair('Dependencies',x.state)}</dl>
    ${select('target','Save as',[['new','New asset'],...(d?[['child','Separate revision of '+d.asset.name+' · based on r'+d.revision.seq]]:[])],'new')}
    <div id="inboxNew">${field('name','Name',x.name,'text','required maxlength="160"')}${select('folder','Category',folderOptions(),s.folder)}</div>
    ${x.issues.length?'<div class="notice">'+x.issues.slice(0,10).map(html).join('<br>')+'</div>'+check('ack','I reviewed these warnings. Keep the captured files.'):''}
    <details><summary>Review files and hashes</summary>${x.files.map(m=>`<div class="block">${html(m.rel)} · ${size(m.bytes)}<small class="location"> ${html(m.hash)}</small></div>`).join('')}</details>
    <p class="muted">A separate revision leaves the current version in place. This captures Blender’s published snapshot. Your open scene stays in Blender.</p>`
  dialog({title:'Review Blender publication',body,ok:'Add to library',setup:form=>{
    form.elements.target.onchange=()=>{const hidden=form.elements.target.value!=='new';form.querySelector('#inboxNew').hidden=hidden;form.elements.name.disabled=hidden}
  },submit:async(v,form,close)=>{
    if(x.issues.length&&!v.ack)throw Error('Review the warnings before adding this copy.')
    const value=await call('publication',{action:'accept',publication,acknowledge:!!v.ack,name:v.name,folder:v.folder,asset:v.target==='child'?d.asset.id:null,base:v.target==='child'?d.revision.id:null})
    close();await checkInbox();await viewResult(value)
    const accepted=await call('detail',{id:value.id,rev:value.rev})
    toast('Blender copy verified and stored.',[['Build preview',()=>runStudio('Preview',{},accepted)]])
  }})
}
async function blenderInbox(){
  const pending=await checkInbox()
  const body=`<p>In a library Blender session, use <b>File → Publish to Asset Library 2</b>. Each publication is a native scene copy. Review it here before adding it.</p>
    <div class="btm">${button('launchInbox','Launch Blender session','external-link','',s.meta.tools?'':'disabled')}${button('refreshInbox','Refresh','restore')}</div>
    ${pending.length?pending.map(x=>x.error?`<p class="notice">Unable to verify publication. ${html(x.error)}</p>`:`<div class="block"><strong>${html(x.name)}</strong>
       <p class="muted">${html(date(x.date))} · ${x.files} files · ${size(x.bytes)}${x.warnings?' · '+x.warnings+' warnings':''}</p>
       ${button('reviewInbox','Review files…','file-text','','data-key="'+x.id+'"')}</div>`).join(''):'<p class="muted">No publications are waiting.</p>'}`
  dialog({title:'Blender inbox',body,ok:null,cancel:'Close',setup:(form,close)=>{
    form.onclick=safe(async e=>{
      const b=e.target.closest('[data-act]');if(!b)return
      close()
      if(b.dataset.act==='launchInbox')return done(await call('launchBlender'))
      if(b.dataset.act==='reviewInbox')return reviewPublication(b.dataset.key)
      return blenderInbox()
    })
  }})
}
function integrationMenu(el){
  menu(el,[['Launch Blender session','external-link',async()=>done(await call('launchBlender')),s.meta.tools],
    ['Blender inbox'+(inboxCount?' · '+inboxCount:''),'layers',blenderInbox],['Send to Blender...','box',()=>setupHandoff('blender'),s.meta.tools&&!!s.detail],['Prepare a file drag','grip-vertical',()=>prepare('file','import'),!!s.detail],null,
    ['Drag into Unreal…','grip-vertical',unrealDrag,!!s.detail],['Add Unreal project plugin...','plus',async()=>done(await call('plugin'))],['Prepare Unreal transfer...','link',()=>setupHandoff('unreal'),!!s.detail],null,
    ['Open workflow guide','circle-help',()=>call('help')]])
}
function cardMenu(target){
  const d=details(),multiple=s.selected.size>1
  menu(target,[multiple?s.selected.size+' assets':d.asset.name,
    !multiple&&['Find similar…','search',()=>findSimilar(d,navigate)],
    !multiple&&['Open working copy','external-link',()=>openWorking(true)],!multiple&&['Edit details','pencil',()=>metadata()],
    !multiple&&[d.asset.star?'Remove favourite':'Add favourite','star',()=>star()],
    ['Move to category','folder',()=>action('move')],['Manage collections','layers',()=>collections()],
    !multiple&&['Add version','history',()=>action('version')],!multiple&&['Export selected package...','export',()=>exportOriginal(s.id,s.rev,d.revision.state==='incomplete')],
    !multiple&&['Send once','grip-vertical',()=>prepare('file','import')],null,
    [d.asset.archive?'Restore from archive':'Archive · keep all files',d.asset.archive?'restore':'archive',archive]])
}
async function backups(){
  const r=await call('recovery'),last=r.last
  const status=r.running?'Backup in progress':r.error?'Needs attention':r.enabled?'Schedule active':'Off'
  const body=`<div class="section"><h3>${html(status)}</h3>
    ${r.error?'<p class="notice">'+html(r.error)+'</p>':''}
    <dl>${pair('Destination',r.folder)}${pair('Last verified',date(last?.date)||'No scheduled backup yet')}${pair('Next attempt',date(r.next))}${last?pair('Recovery point',last.count+' files · '+size(last.bytes))+pair('Reused',last.shared+' files · '+size(last.sharedBytes)):''}</dl>
    ${r.sameDrive?'<p class="notice">This folder is on the library drive. Choose a separate drive to protect against drive failure.</p>':''}
    <div class="btm">${r.enabled&&!r.running?button('runPoint','Back up now','download')+button('pause','Turn off schedule','clock'):''}${button('restorePoint','Restore to a new folder…','restore')}</div></div>
    ${select('period','While Asset Library is open',[[1,'Hourly'],[6,'Every 6 hours'],[12,'Every 12 hours'],[24,'Daily'],[72,'Every 3 days'],[168,'Weekly']],r.period)}
    <p>Choose a folder to enable or change the schedule. An overdue backup starts when the library is next open and idle.</p>
    <p class="muted">Each point restores on its own. Unchanged files may share disk space between points. Every seventh interval starts a fresh copy. Leave the backup files untouched. Nothing expires automatically.</p>
    ${r.history.length?'<details><summary>Recent recovery points</summary>'+r.history.map(x=>'<p>'+html(date(x.date)+' · '+(x.full?'Full':'Incremental')+' · '+size(x.bytes-x.sharedBytes)+' written')+'<br><span class="muted location">'+html(x.dir)+'</span></p>').join('')+'</details>':''}`
  dialog({title:'Scheduled backups',body,ok:r.running?null:'Choose backup folder…',cancel:'Close',
    setup:(form,close)=>{form.onclick=safe(async e=>{
      const action=e.target.closest('[data-act]')?.dataset.act;if(!action)return
      close()
      if(action==='restorePoint')return done(await call('restore'))
      if(action==='pause')await call('recovery',{action:'configure',enabled:false})
      if(action==='runPoint')await call('recovery',{action:'run'})
      return backups()
    })},submit:async(v,form,close)=>{
      const active=await call('recovery',{action:'configure',period:Number(v.period),enabled:true})
      if(!active)return false
      close();toast('Backup schedule saved. The first recovery point is due now.')
      const current=await call('overview')
      if(!current.active.length)await call('recovery',{action:'run'})
      return backups()
    }})
}
async function storageReport(){
  const x=await call('storage'),d=x.directories
  const section=(title,bytes,color)=>`<div class="disk-row"><span>${html(title)}</span><span>${size(bytes)}</span>
    <span class="disk-track"><i style="width:${Math.min(100,100*bytes/Math.max(x.stored,1)).toFixed(2)}%;background:${color}"></i></span></div>`
  const body=`<div class="section"><h3>${size(x.stored)} in ${number(x.files)} unique files</h3>
    ${section('Originals, dependencies and revision files',x.originals,'#e99045')}
    ${section('Saved previews and thumbnails',x.previews,'#77b8bf')}
    ${section('Manifests and supporting files',x.stored-x.originals-x.previews,'#9996ce')}
    <p class="muted">Sharing ${number(x.reused)} duplicate references saves ${size(x.savings)}. Archived assets stay in storage.</p></div>
    <dl>${pair('Catalogue',size(x.db))}${pair('Visual index',size(x.visual))}${Object.entries(d).map(([key,value])=>pair(({Working:'Working copies',Pins:'Pinned files',Quarantine:'Quarantine',Staging:'Staging',Transfers:'Transfers'})[key],size(value.bytes)+' · '+number(value.files)+' files')).join('')}${pair('Drive free',size(x.free)+' of '+size(x.capacity))}</dl>
    <div class="section"><h3>${size(x.cache.bytes)} reclaimable</h3><p class="muted">${number(x.cache.count)} rebuilt card images. Only this display cache can be cleared here. Working copies may contain unsaved changes.</p>${x.cache.count?button('clearCards','Clear display cache…','restore'):''}</div>`
  dialog({title:'Storage',body,ok:null,cancel:'Close',setup:(form,close)=>{
    form.onclick=safe(async e=>{
      if(!e.target.closest('[data-act="clearCards"]'))return
      const cleared=await call('clearCards');if(!cleared)return
      close();window.dispatchEvent(new Event('clear-cards'));await update()
      toast(size(cleared.bytes)+' of local card images cleared.');return storageReport()
    })
  }})
}
async function settings(){
  const a=s.about,m=await call('overview')
  const body=`<div class="section"><h3>Local library</h3>${m.storageWarning?'<p class="notice">'+html(m.storageWarning)+'</p>':''}${m.recovery?.length?'<p class="notice">'+m.recovery.length+' staging folders need review. No files were removed.</p>':''}<dl>${pair('Location',m.root)}${pair('Assets',m.counts.total+' total · '+m.counts.archived+' archived')}${pair('Revisions',m.counts.revisions)}${pair('Stored files',size(m.counts.stored))}${pair('Library ID',m.uuid)}</dl>
    <div class="btm">${button('storage','Storage','box')}${button('switch','Open library','folder')}${button('new','New library','plus')}</div></div>
    <div class="section"><h3>Data protection</h3><p class="muted">Verify original files and derivatives. Backups include archived assets, working copies and pinned files. Restore creates a separate library.</p>
    <p class="${m.schedule?.error?'notice':'muted'}">${m.schedule?.error?'Scheduled backup needs attention':m.schedule?.enabled?'Scheduled backups on · '+(m.schedule.last?'Last verified '+html(date(m.schedule.last.date)):'First backup due'):'Scheduled backups are off'}</p>
    <div class="btm">${button('schedule','Scheduled backups','clock')}${button('audit','Verify library','check')}${button('backup','Back up...','download')}${button('restore','Restore backup...','restore')}</div></div>
    <div><h3>Asset Library ${html(a.version)}</h3><p class="muted">${a.blender?html(a.tool):'Blender tools unavailable'} · Electron ${html(a.runtime)} · Local build</p><div class="btm">${button('guide','Workflow guide','circle-help')}${button('jobs','View activity','activity')}</div></div>`
  dialog({title:'Settings',body,ok:null,cancel:'Close',setup:(form,close)=>{
    form.onclick=safe(async e=>{
      const cmd=e.target.closest('[data-act]')?.dataset.act;if(!cmd)return
      close()
      if(cmd==='storage')return storageReport()
      if(cmd==='schedule')return backups()
      if(cmd==='audit')return done(await call('verify'))
      if(cmd==='jobs')return jobs()
      if(cmd==='guide')return call('help')
      if(['new','switch'].includes(cmd))return call('selectLibrary',{create:cmd==='new'})
      if(cmd==='backup'||cmd==='restore')return done(await call(cmd))
    })
  }})
}
let jobTimer
async function updateJobs(){
  const el=$('joblist');if(!el)return
  const list=await call('jobs')
  if(!el.isConnected)return
  el.innerHTML=list.map(j=>`<div class="reviewItem"><div class="row between"><strong>${html(j.op)} · ${html(j.subject)}</strong><span class="${j.state==='done'?'ok':'warn'}">${html(j.state)}</span></div>
    <p class="muted">${date(j.start)} · ${html(j.message||'In progress')}</p>
    ${j.state==='running'?button('cancel','Cancel job','x','','data-id="'+j.id+'"'):button('jobReport','View report','file-text','link','data-id="'+j.id+'"')}</div>`).join('')||'<p>No operations recorded.</p>'
}
function jobs(){
  dialog({title:'Activity and reports',body:'<div id="joblist"></div>',wide:true,ok:null,cancel:'Close',
    setup(form){
      form.onclick=safe(async e=>{const b=e.target.closest('[data-id]');if(b){if(b.dataset.act==='jobReport'){const r=await call('jobReport',{id:b.dataset.id});return report(r.op+' report',r.message||r.state,r.result||r)}await call('cancel',{job:b.dataset.id});await updateJobs()}})
      updateJobs();clearInterval(jobTimer);jobTimer=setInterval(updateJobs,1500)
    },afterClose:()=>clearInterval(jobTimer)})
}
async function locateMissing(){
  let state=await call('relink',{...pointer(),action:'start'}),complete=false
  const ticket=state.ticket,fn=async request=>call('relink',{ticket,...request})
  const controls=rows=>rows.map(x=>`<div class="block">
    <b>${html(x.target||x.ref)}</b><p class="muted">${html(x.kind+' · referenced by '+x.from)}</p>
    ${x.issue?'<p class="warn">'+html(x.issue)+'</p>':`<div class="row">
      ${select('link'+x.index,x.candidates.length>1?'Multiple matches · choose one':x.candidates.length?'Suggested file':'No match yet',
        [['','Skip'],...x.candidates.map(c=>[c.token,c.label+' · '+size(c.bytes)])],x.candidates.length===1?x.candidates[0].token:'')}
      ${button('locateOne','Choose…','folder','','data-i="'+x.index+'"')}</div>${x.more?'<small>First 16 results shown. Choose a file directly for more.</small>':''}`}</div>`).join('')
  dialog({title:'Locate missing files',wide:true,body:`<p>Choose replacements for missing relative references. Check the matches before saving. Existing files and the current version will stay in place.</p>
    <div class="row between">${button('locateMany','Search a folder…','folder')}<span class="muted">${state.rows.length} unresolved</span></div>
    <div id="relinkRows">${controls(state.rows)}</div>
    ${check('partial','Allow a separate incomplete revision if other references remain')}
    <p class="muted">For linked files outside the project, sequences or tiles, relink in the authoring app and use Add repaired package.</p>`,
    ok:state.rows.some(x=>x.target)?'Save repaired version':null,cancel:'Cancel',setup:form=>{
      form.onclick=safe(async e=>{
        const btn=e.target.closest('[data-act]');if(!btn)return
        const before=Object.fromEntries(new FormData(form)),manual=btn.dataset.act==='locateOne'
        const update=await fn({action:manual?'file':'folder',index:Number(btn.dataset.i)})
        if(!update||!form.isConnected)return
        state=update;form.querySelector('#relinkRows').innerHTML=controls(state.rows)
        if(manual)for(const row of state.rows){
          const name='link'+row.index
          if(row.index!==Number(btn.dataset.i)&&before[name]!==undefined&&form.elements[name])form.elements[name].value=before[name]
        }
      })
    },submit:async(v,f,close)=>{
      const selections=state.rows.map(r=>({index:r.index,token:v['link'+r.index]})).filter(x=>x.token)
      const value=await fn({action:'save',selections,allowPartial:!!v.partial})
      complete=true;close();await viewResult(value);toast(value.message)
    },afterClose:()=>{if(!complete)fn({action:'cancel'}).catch(()=>{})}})
}
async function action(k,b){
  const d=details(),r=d.revision,a=d.asset,base={id:a.id,rev:r.id,seq:r.seq,name:a.name}
  switch(k){
    case 'tangents':return prepareTangents()
    case 'open':return openWorking()
    case 'edit':return openWorking(true)
    case 'metadata':return metadata()
    case 'previousDetails':{
      const list=await call('previousDetails',{id:a.id})
      if(!list.length){toast('There are no earlier metadata edits for this asset.');return}
      const map={name:'Name',tags:'Tags',notes:'Notes',attributes:'Other fields'}
      dialog({title:'Previous details',body:'<p>Review the fields as they were before an edit. Restoring those fields records another edit.</p>'+select('i','Before the change',list.map((item,i)=>[i,date(item.date)+' · '+Object.keys(item.before).map(k=>map[k]||k).join(', ')]),0)+'<pre id="editPreview" class="report"></pre>',ok:'Restore these fields',setup:form=>{const el=form.querySelector('select');el.onchange=()=>{$('editPreview').textContent=JSON.stringify(list[Number(el.value)].before,null,2)};el.onchange()},submit:async v=>{const value=list[Number(v.i)].before;await edit('metadata',value,[{id:a.id,generation:a.generation}]);toast('Selected details restored.')}})
      return
    }
    case 'move':return dialog({title:'Move to category',body:select('folder','Category',folderOptions(),a.folder),ok:'Move',submit:async v=>{await edit('move',v.folder);toast('Category saved.')}})
    case 'batchTag':return dialog({title:'Set tags for '+s.selected.size+' assets',body:field('tags','Replace tags with')+'<p class="muted">Existing tags on these assets will be replaced.</p>',submit:async v=>edit('metadata',{tags:v.tags})})
    case 'collect':return collections()
    case 'verify':{
      try{const x=await call('verify',pointer());done(x)}finally{await inspect(a.id,r.id)}return
    }
    case 'inspect':return runStudio('Inspect')
    case 'drag':return prepare('file','import')
    case 'render':return renderMaterial()
    case 'savedCard':return dialog({title:'Saved thumbnail',body:'<img class="original-art" alt="Stored thumbnail" src="'+media(a.id,r.id,'saved')+'">',ok:null,cancel:'Close'})
    case 'material':return studio('Material')
    case 'version':return pick('files',base)
    case 'relink':return locateMissing()
    case 'resolve':return pick('package',{...base,repair:true})
    case 'work':return call('work',{...pointer(),work:b.dataset.work})
    case 'capture':{
      const work=b.dataset.work,items=await call('workEntries',{id:a.id,rev:r.id,work})
      return dialog({title:'Capture saved edits',body:select('entry','Saved file',items.choices,items.proposed)+field('label','Version label','Captured edit','text','required')+'<p>Save and close your editor first. This creates a child of the selected revision. A later current version will be kept.</p>',ok:'Capture',submit:async(v,form,close)=>{
        const val=await call('capture',{id:a.id,rev:r.id,work,entry:v.entry,label:v.label});close();await viewResult(val);toast(val.message)
      }})
    }
    case 'current':return confirmAction('Make revision '+r.seq+' current?','This changes the active version for '+a.name+'. Every later revision will still be available.','Make current',async()=>{
      await edit('current',r.id,[{id:a.id,generation:a.generation}]);toast('Current revision changed.')
    })
    case 'compare':return compare()
  }
}
return {action,folder,folderMenu,removeSet,setDialog,moveDrop,filters,drop,importMenu,studioMenu,exportMenu,integrationMenu,checkInbox,settings,backups,jobs,updateJobs,cardMenu,dragReady}
}

