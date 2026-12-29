import {$,html,icon,button,field,select,check,options,pair,size,number,date,media,call,safe,toast,menu,closeMenu,dialog,confirmAction,report,showError,announce} from './dom.js'
import * as preview from './preview.js'
import {workflows} from './workflows.js'
for(const node of document.querySelectorAll('[data-icon]'))node.innerHTML=icon(node.dataset.icon)
const state={meta:null,about:null,selected:new Map(),rows:new Map(),open:new Set(),loaded:new Set(),locked:new Map(),filter:{},recent:[],view:'grid',tab:'details',
  scope:'all',folder:'',set:'',id:'',rev:'',detail:null,total:0,version:0,inspecting:0,sort:'variety',start:0,cols:1,limit:90}
const s=state,scroller=$('scroller'),grid=$('grid'),bar=$('search')
let scaleSet=false
const autoScale=()=>innerWidth>=1440?164:innerWidth>=1080?148:136
let searchTimer,browseId=0,selectionId=0,renderFrame=0,dragging=null,progressTimer,releaseFocus
const storage=k=>'al2.'+s.meta.uuid+'.'+k
function persist(){
  try{localStorage.setItem(storage('view'),JSON.stringify({sort:s.sort,view:s.view,scale:scaleSet?$('scale').value:null,recent:s.recent,open:[...s.open]}))}catch{}
}
function initialize(){
  let v={};try{v=JSON.parse(localStorage.getItem(storage('view'))||'{}')}catch{}
  s.view=v.view==='list'?'list':'grid';s.sort=v.sort||'variety';$('sort').value=s.sort
  s.recent=Array.isArray(v.recent)?v.recent.slice(0,100):[];s.open=new Set(v.open||[])
  scaleSet=!!v.scale;$('scale').value=v.scale||autoScale()
}
const scopeTitle=()=>s.meta.folders.find(f=>f.id===s.folder)?.name||s.meta.sets.find(c=>c.id===s.set)?.name||({all:'All assets',stars:'Favourites',recent:'Recent',review:'Needs review',archived:'Archived'})[s.scope]
function pathOf(folder){
  const list=[];let d=s.meta?.folders.find(r=>r.id===folder)
  while(d&&list.length<100){list.unshift(d.name);d=s.meta.folders.find(t=>t.id===d.parent)}
  return list.join(' / ')
}
function allFolderOptions(){return [['','No category'],...s.meta.folders.map(t=>[t.id,pathOf(t.id)])]}
function chooseAll(){return [...s.selected.values()].map(({id,generation})=>({id,generation}))}
function sidebar(){
  const c=s.meta.counts
  const item=(scope,label,glyph,count='')=>`<button class="navrow ${s.scope===scope&&!s.folder&&!s.set?'on':''}" data-scope="${scope}" ${s.scope===scope&&!s.folder&&!s.set?'aria-current="page"':''}>${icon(glyph)}<span class="clip">${label}</span><small>${count}</small></button>`
  $('scope').innerHTML=item('all','All assets','layers',c.total-c.archived)+item('stars','Favourites','star')+item('recent','Recent','clock')+item('review','Needs review','warning')
  $('archiveNav').innerHTML=item('archived','Archived','archive',c.archived)
  const folderHtml=(parent,level=0)=>s.meta.folders.filter(f=>f.parent===parent).map(f=>{
    const children=s.meta.folders.some(t=>t.parent===f.id),open=s.open.has(f.id)
    return `<div class="tree-row ${f.id===s.folder?'on':''}" data-dir="${f.id}" style="--level:${level}" title="${html(pathOf(f.id))}">
    ${children?`<button class="bare arrow" aria-label="${open?'Collapse':'Expand'} ${html(f.name)}" aria-expanded="${open}">${icon(open?'chevron-down':'chevron-right')}</button>`:'<span class="arrow"></span>'}
    <button class="category" draggable="true">${icon('folder')}<span class="clip">${html(f.name)}</span></button>
    <button class="bare more" aria-label="Category actions for ${html(f.name)}">${icon('dots')}</button></div>${open&&children?folderHtml(f.id,level+1):''}`
  }).join('')
  $('tree').innerHTML=folderHtml('')
  $('sets').innerHTML=s.meta.sets.map(o=>`<button class="navrow ${s.set===o.id?'on':''}" data-set="${o.id}" title="${html(o.name)}">${icon('square-stack')}<span class="clip">${html(o.name)}</span></button>`).join('')||'<span style="display:block;padding:0 12px 5px" class="muted">No collections yet</span>'
  $('saved').innerHTML=s.meta.saved.length?`<div class="side-heading"><h2>Saved searches</h2></div>${s.meta.saved.map(o=>`<button class="navrow" data-saved="${o.id}" title="${html(o.name)}">${icon('search')}<span class="clip">${html(o.name)}</span></button>`).join('')}`:''
}
function filters(){
  const active=Object.entries(s.filter).filter(([k,v])=>!!v)
  const label=s.folder||s.set||s.scope!=='all'?scopeTitle():''
  const ctx=$('context');ctx.hidden=!label&&!active.length&&!bar.value
  ctx.innerHTML=`<strong class="clip grow">${html([label||'All assets',bar.value?'Search results':'',active.length?active.length+' filters':''].filter(Boolean).join('  /  '))}</strong>${button('reset','Clear','x') }`
  $('filters').classList.toggle('on',!!active.length)
  $('clearSearch').hidden=!bar.value
  $('gridBtn').setAttribute('aria-pressed',s.view==='grid');$('listBtn').setAttribute('aria-pressed',s.view==='list')
  $('scale').disabled=s.view!=='grid'
}
function query(){return {...s.filter,query:bar.value.trim(),scope:s.scope,recent:s.recent,sort:s.sort,folder:s.folder,set:s.set}}
function counts(){
  $('selection').textContent=number(s.total)+' asset'+(s.total===1?'':'s')+'  •  '+s.selected.size+' selected'
  const el=$('multi');el.hidden=s.selected.size<2
  if(!el.hidden)el.innerHTML=`<strong>${s.selected.size} selected</strong>${button('move','Move','folder')}${button('batchTag','Tag','pencil')}${button('archive',s.scope==='archived'?'Restore':'Archive','archive','emphasis')}${button('single','Clear')}`
}
function headerRow(asset){return {id:asset.id,generation:asset.generation,name:asset.name,archive:!!asset.archive,current:asset.current}}
async function inspect(id,rev,tab=s.tab){
  const ticket=++s.inspecting
  s.id=id||'';s.rev=rev||'';s.tab=tab
  if(!id){s.detail=null;drawInspector();return}
  const data=await call('detail',{id,rev})
  if(ticket!==s.inspecting)return
  s.detail=data;s.rev=data.revision.id
  if(s.selected.has(id))s.selected.set(id,headerRow(data.asset))
  drawInspector()
}
function recent(id){
  if(s.scope==='recent')return
  s.recent=[id,...s.recent.filter(t=>t!==id)].slice(0,100);persist()
}
async function choose(row,{add=false,manual=true,rev=null,range=false}={}){
  if(!row)return
  const selection=++selectionId
  if(range&&s.selected.size&&Number.isInteger(row.index)){
    if(Math.abs(row.index-s.start)>=1000){
      toast('Shift-click selects up to 1,000 assets at a time. The previous selection is unchanged.')
      return
    }
    const from=Math.min(row.index,s.start),to=Math.max(row.index,s.start),ticket=browseId,batch=new Map()
    for(let p=Math.floor(from/s.limit)*s.limit;p<=to;p+=s.limit){
      await loadPage(p)
      if(ticket!==browseId||selection!==selectionId)return
      // A 1,000-item range spans more pages than the scroll cache holds.
      for(let i=Math.max(p,from);i<=Math.min(p+s.limit-1,to);i++){
        const a=s.rows.get(i)
        if(!a)throw Error('The selection changed while loading. Select the range again.')
        batch.set(a.id,headerRow(a))
      }
    }
    s.selected.clear()
    for(const [id,item] of batch)s.selected.set(id,item)
  }else{
    if(!add)s.selected.clear()
    if(add&&s.selected.has(row.id))s.selected.delete(row.id);else s.selected.set(row.id,headerRow(row))
    s.start=row.index??0
  }
  const selected=s.selected.has(row.id)?row:Array.from(s.selected.values()).at(-1)
  if(manual&&selected)recent(selected.id)
  counts();paintSelection()
  await inspect(selected?.id,rev||selected?.current,manual&&s.tab==='history'?'details':s.tab)
}
function paintSelection(){
  for(const c of grid.children){
    const yes=s.selected.has(c.dataset.id)
    c.classList.toggle('selected',yes);c.setAttribute('aria-selected',yes)
    c.querySelector('.selmark').hidden=!yes
  }
  const card=grid.querySelector('.selected')
  if(card)scroller.setAttribute('aria-activedescendant',card.id);else scroller.removeAttribute('aria-activedescendant')
}
function card(el,r){
  const label=r.name,types=[r.ext]
  const image=r.kind==='image'&&['jpg','jpeg','png','webp','bmp','gif'].includes(r.ext)
  const pic=r.thumb||image
  el.className='card '+s.view;el.id='row-'+r.id;el.dataset.id=r.id;el.dataset.index=r.index;el.draggable=true
  el.setAttribute('role','option');el.setAttribute('aria-label',label+' · '+r.ext.toUpperCase()+' · revision '+r.seq)
  el.setAttribute('aria-posinset',r.index+1);el.setAttribute('aria-setsize',s.total)
  el.title=label+'\n'+pathOf(r.folder)+'\n'+size(r.bytes)+' · Revision '+r.seq
  const match=r.matched?.find(v=>v!==r.seq)
  el.innerHTML=`<div class="thumb ${!pic?'document':''}"><div class="filetype">${icon(r.kind==='model'?'box':r.kind==='image'?'swatch-book':'file-text')}${html(r.ext.toUpperCase())}</div></div>
    <div class="cardmeta"><span class="clip cardname">${html(label)}</span><div class="badges">
    ${types.map(t=>`<span title="Current revision" class="badge">${html(t.toUpperCase())}</span>`).join('')}
    ${r.broken||r.state==='incomplete'?'<span class="badge issue">Review</span>':match?`<span class="badge mini">r${match} match</span>`:r.versions>1?`<span class="badge mini" title="${html(r.types.split(',').map(t=>t.toUpperCase()).join(' · '))} in history">r${r.seq} · ${r.versions} versions</span>`:''}</div></div>
    ${s.view==='list'?`<div class="extra clip">${html(pathOf(r.folder))}<br>${size(r.bytes)}</div>`:''}
    <button class="bare star ${r.star?'fav':''}" aria-label="${r.star?'Remove favourite':'Add favourite'}" title="${r.star?'Remove favourite':'Add favourite'}" tabindex="-1">${icon('star')}</button>
    <span class="selmark" hidden>${icon('check')}</span>`
  if(pic){
    const img=new Image();img.alt='';img.draggable=false;img.decoding='async'
    const thumb=el.querySelector('.thumb')
    img.onload=()=>{if(image)img.classList.add('photo');else if(img.naturalWidth>850)img.classList.add('wide');thumb.replaceChildren(img)}
    img.onerror=()=>{thumb.classList.add('absent');if(thumb.firstElementChild)thumb.firstElementChild.style.opacity='1'}
    const swatch=preview.cardImage(r.current)
    if(swatch)img.title='Preview with Blender viewport colours'
    img.src=swatch||media(r.id,r.current,image&&!r.thumb?'image':'thumb')+(r.renderKey?'?v='+r.renderKey:'')
    thumb.firstElementChild.style.opacity='0'
  }else preview.requestThumbnail(r,el)
}
function geometry(){
  const full=grid.clientWidth, gap=Math.round(parseFloat(getComputedStyle(document.body).getPropertyValue('--render-gap'))||9)
  const columns=s.view==='list'?1:Math.max(1,Math.floor((full+gap)/(Number($('scale').value)+gap)))
  const w=(full-gap*(columns-1))/columns,h=s.view==='list'?65:Math.round(Math.min(w*(innerHeight<=795?.88:.94),285))+(innerWidth>=1550?59:52)
  return {gap,w,h,columns,stride:h+gap}
}
// Chromium caps a single element's height. Keep the scrollbar bounded even
// at high DPI and project just the visible rows into that physical space.
function viewport({columns,stride,gap}=geometry()){
  const height=Math.max(0,Math.ceil(s.total/columns)*stride-gap)
  const track=Math.min(height,8000000)
  const style=getComputedStyle(grid),pad=(parseFloat(style.marginTop)||0)+(parseFloat(style.marginBottom)||0)
  const visible=scroller.clientHeight,range=Math.max(0,track+pad-visible)
  const extent=Math.max(0,height+pad-visible)
  const scale=range&&height>track?extent/range:1
  const top=()=>{
    const y=scroller.scrollTop
    return scale===1?y:y>=range-1?extent:Math.max(0,Math.round(y*scale))
  }
  const seek=y=>{scroller.scrollTop=Math.min(extent,Math.max(0,y))/scale}
  const apply=()=>{
    grid.style.height=track+'px'
    grid.style.overflow=scale>1?'clip':''
    grid.style.overflowClipMargin=scale>1?'5px':''
    scroller.style.overflowAnchor='none'
  }
  return {apply,top,seek,visible,scale,extent,pad}
}
function paint(){
  cancelAnimationFrame(renderFrame)
  const g=geometry(),{gap,w,h,columns,stride}=g
  const v=viewport(g)
  v.apply()
  const y=v.top(),shift=y-scroller.scrollTop
  s.cols=columns
  const first=Math.max(0,Math.floor(y/stride)-1)*columns
  const last=Math.min(s.total,(Math.ceil((y+v.visible)/stride)+2)*columns)
  const old=new Map(Array.from(grid.children,c=>[Number(c.dataset.index),c]))
  for(let i=first;i<last;i++){
    const r=s.rows.get(i)
    if(!r){
      const p=Math.floor(i/s.limit)*s.limit
      if(!s.loaded.has(p)&&!s.locked.has(p)&&s.locked.size<3)loadPage(p).then(queuePaint).catch(showError)
      continue
    }
    const el=old.get(i)||document.createElement('div')
    if(!old.has(i)||el.dataset.id!==r.id||el.classList.contains('list')!==(s.view==='list')){
      card(el,r);grid.append(el)
    }
    old.delete(i)
    el.style.cssText=`width:${w}px;height:${h}px;left:${(i%columns)*(w+gap)}px;top:${Math.floor(i/columns)*stride-shift}px`
  }
  for(const c of old.values())c.remove()
  paintSelection()
}
function queuePaint(){cancelAnimationFrame(renderFrame);renderFrame=requestAnimationFrame(paint)}
async function loadPage(offset){
  if(s.loaded.has(offset))return
  if(s.locked.has(offset))return s.locked.get(offset)
  const current=browseId
  const task=call('browse',{...query(),offset,limit:s.limit}).then(r=>{
    if(current!==browseId)return
    s.loaded.add(offset);s.total=r.total
    r.rows.forEach((a,i)=>{a.index=offset+i;s.rows.set(a.index,a)})
    if(s.loaded.size>10){
      for(const old of [...s.loaded])if(Math.abs(old-offset)>s.limit*4){
        for(let i=old;i<old+s.limit;i++)s.rows.delete(i)
        s.loaded.delete(old)
      }
    }
  }).finally(()=>{if(current===browseId)s.locked.delete(offset)})
  s.locked.set(offset,task);return task
}
async function reload(opts={}){
  const ticket=++browseId,scroll=opts.scroll?viewport().top():0
  if(opts.meta!==false){const current=await call('overview');if(ticket!==browseId)return;s.meta=current;sidebar()}
  filters();s.loaded.clear();s.locked.clear();s.rows.clear();s.total=0
  await loadPage(0);if(ticket!==browseId)return
  const g=geometry(),{columns,stride}=g,v=viewport(g)
  const approx=Math.max(0,Math.min(s.total-1,Math.floor(Math.min(scroll,v.extent)/stride)*columns))
  if(approx>=s.limit)await loadPage(Math.floor(approx/s.limit)*s.limit)
  if(ticket!==browseId)return
  grid.replaceChildren();v.apply();v.seek(scroll)
  const empty=$('empty');empty.hidden=s.total>0
  empty.innerHTML=`${icon(s.scope==='archived'?'archive':bar.value?'search':'box')}<strong>${s.scope==='archived'&&!bar.value?'No archived assets':bar.value||Object.values(s.filter).some(Boolean)?'No matching assets':'No assets here yet'}</strong>
    <span>${s.scope==='archived'?'Archived originals and all versions remain available here.':'Drop files or a folder here, or change the current filters.'}</span>${button('reset','Show all assets','layers')}`
  const requested=opts.id||(opts.keep?s.id:null)
  let row=requested?[...s.rows.values()].find(x=>x.id===requested):null
  if(requested&&opts.pinned&&!row){
    const d=await call('detail',{id:requested});if(ticket!==browseId)return;row=headerRow(d.asset)
  }
  if(!row)row=s.rows.get(Math.min(opts.near??approx,Math.max(0,s.total-1)))||s.rows.get(0)
  s.selected.clear()
  if(row)s.selected.set(row.id,headerRow(row))
  s.start=row?.index??0
  counts();paint()
  if(!opts.keep)s.tab='details'
  const version=row&&row.id===requested?(opts.rev||(opts.keep?s.rev:null)):null
  await inspect(row?.id,version||row?.current)
  if(ticket===browseId&&opts.reveal&&row?.index!=null)scrollToIndex(row.index)
}
async function navigate({scope='all',folder='',set='',filter={},query='',sort=s.sort,view=s.view}={},opts={}){
  Object.assign(s,{scope,folder,set,filter,sort,view});bar.value=query;$('sort').value=sort
  sidebar();persist();await reload({meta:opts.meta??false,...opts})
}
function scrollToIndex(i){
  const g=geometry(),{columns,stride}=g,top=Math.floor(i/columns)*stride,v=viewport(g)
  v.apply()
  const y=v.top()
  if(i===s.total-1&&i>0)v.seek(v.extent)
  else if(top<y)v.seek(top)
  else if(top+g.h+v.pad>y+v.visible)v.seek(top+g.h+v.pad-v.visible)
  paint()
}

function drawInspector(){
  const d=s.detail
  $('unselected').hidden=!!d;$('inspectorBody').hidden=!d;$('stage').hidden=!d
  if(!d){preview.clear();$('unselected').innerHTML=icon('panel-right')+'<strong>No selection</strong><span>Choose an asset to inspect it.</span>';return}
  const {asset:a,revision:r}=d
  const src=d.members.filter(t=>['entry','dependency','companion'].includes(t.role))
  const good=src.every(t=>t.verified&&!t.problem),current=a.current===r.id
  const safeOpen=['png','jpg','jpeg','webp','gif','bmp'].includes(r.ext)||r.kind==='model'&&s.meta.tools&&!['ma','max','mb','3ds','c4d','3dm'].includes(r.ext)
  const openLabel=!safeOpen?'View copy':r.recipe.generated?'Open copy':'Open original'
  const name=a.name
  const native=d.history.find(t=>!t.generated&&t.ext==='blend')
  const selectedNative=native?.id===r.id
  const nativeLabel=native&&(!selectedNative||d.history.length>1)?`<div class="nativeRow">${selectedNative?'<strong>Native BLEND master · r'+r.seq+'</strong>':`<span>${r.recipe.generated?'Derivative':html(r.ext.toUpperCase())+' version'} · r${r.seq}</span>${button('selectRev','Native BLEND · r'+native.seq,'layers','link','data-rev="'+native.id+'" title="Select native Blender master"')}`}${!current&&selectedNative?button('selectRev','Return to current','history','link','data-rev="'+a.current+'"'):''}</div>`:''
  const help=a.archive?'Restore this asset to its previous category.':'Archive removes it from active views and keeps every file.'
  const state={unknown:'Review dependencies',incomplete:'Missing files',complete:'References checked',embedded:'Embedded files'}[r.state]
  const ok=['complete','embedded'].includes(r.state)
  $('identity').innerHTML=`<div id="nameRow"><h1 id="assetName" class="clip" title="${html(name)}">${html(name)}</h1>${!current&&!selectedNative?'<span class="badge issue">Other revision</span>':''}${a.archive?'<span class="badge">Archived</span>':''}
    <button class="bare ${a.star?'starred':''}" data-act="star" title="${a.star?'Remove favourite':'Add favourite'}" aria-label="Toggle favourite" aria-pressed="${a.star}">${icon('star')}</button></div>
    <div id="actions">${button('open',openLabel,'external-link','primary',good?'':'disabled')}${button('export','Export','export','','id="exportBtn"')}
    ${button('archive',a.archive?'Restore':'Archive',a.archive?'restore':'archive',a.archive?'restore':'','id="archive" aria-describedby="archiveHelp" aria-keyshortcuts="Alt+A" title="Archive or restore the selected asset · Alt+A"')}${button('more','','dots','square','title="More actions" aria-label="More asset actions"')}</div>
    <div id="archiveHelp">${help}</div>${nativeLabel}
    <div class="chips"><span class="badge">${html(r.ext.toUpperCase())}</span><button data-act="history" title="Show version history">Revision ${r.seq}</button>
    <span class="divider"></span><button data-act="verify" title="Verify every captured file now"><i class="${good?'ok':'bad'}">${icon(good?'circlecheck':'warning')}</i>${good?r.recipe.generated?'File verified':'Original verified':'Check files'}</button>
    <span class="divider"></span><button data-act="files" title="Inspect dependencies"><i class="${ok?'ok':'warn'}">${icon(ok?'circlecheck':'warning')}</i>${state}</button></div>`
  if($('catalogStatus').textContent)$('archive').disabled=true
  drawTab();preview.show(d).catch(showError)
}
const displayStat=(label,v)=>pair(label,number(v))
window.addEventListener('preview-palette',e=>{
  if(s.tab==='materials'&&s.detail?.revision.id===e.detail.rev)drawTab()
})
function drawTab(){
  const d=s.detail;if(!d)return
  const {asset:a,revision:r}=d,info=r.info||{}
  const latest=d.receipts.find(t=>t.role==='inspect'||t.role==='preview'||t.role==='render')?.report?.info
  const actual=latest||info,attrs=a.attributes,display=d.outputs.find(t=>t.role==='preview')?.report?.proxy||info.proxy
  const clips=info.actions||[],proxyClips=display?.actions||[]
  const flags=[...r.recipe.issues||[]]
  if(info.validation?.warnings)flags.push('Khronos validator · '+info.validation.warnings+' warnings. '+(info.validation.messages.find(t=>t.level===1)?.message||''))
  if(info.workerWarnings?.length)flags.push(...info.workerWarnings)
  if(info.newer&&!flags.length)flags.push('A newer Blender build was used. Do not resave automatically.')
  $('tabs').innerHTML=['details','materials','history','files'].map(k=>`<button role="tab" id="tab-${k}" data-act="${k}" aria-selected="${s.tab===k}">${k[0].toUpperCase()+k.slice(1)}</button>`).join('')
  const panel=$('panel');panel.setAttribute('aria-labelledby','tab-'+s.tab)
  let body=''
  if(s.tab==='details'){
    const bounds=actual.bounds?.map(n=>Number(n.toFixed(3))).join(' × ')
    const measures=info.sourceMeasures||Object.keys(info)
    const reading=k=>measures.includes(k)?info[k]:latest?.[k]??info[k]
    const workerFields=['vertices','triangles','objects','materials','uvSets'].filter(k=>!measures.includes(k)&&reading(k)!=null)
    const basis=info.basis||latest?.basis
    const triangles=reading('triangles')
    body=`<dl>${pair('Type',({model:'3D model',image:'Image',file:'File'})[r.kind])}${pair('Category',d.trail||'Uncategorised')}
    ${pair('Dimensions',bounds?bounds+' '+(actual.units==='METRIC'&&actual.scale===1?'m':'scene units'):null)}
    ${displayStat('Vertices',reading('vertices'))}${displayStat('Triangles',triangles)}
    ${pair('Description',attrs.description||a.notes||'')}${displayStat('Objects',reading('objects'))}
    ${displayStat('Materials',reading('materials'))}${displayStat('UV sets',reading('uvSets'))}
    ${info.modifiers?displayStat('Modifiers',info.modifiers):''}${info.bones?displayStat('Bones',info.bones):''}${info.shapeKeys?displayStat('Shape keys',info.shapeKeys):''}
    ${pair('Animation',clips.join(', '))}${pair('Tags',a.tags)}${pair('Size',size(r.bytes))}${pair('File',r.entry)}${pair('Measured on',basis)}
    ${workerFields.length?pair(latest?'Blender reading':info.legacyStats?'Legacy worker':'Blender worker',workerFields.join(', ')):''}
    ${pair('Preview',r.info.playable?'Original '+r.ext.toUpperCase():d.members.some(m=>m.role==='display')?'Custom display model':display?'Generated preview':r.kind==='image'?'Original image':'Still or file icon')}
    ${pair('Author',attrs.author)}${pair('Source',attrs.source)}${pair('Licence',attrs.licence)}${pair('Review',attrs.review)}
    ${attrs.description?pair('Notes',a.notes):''}</dl>
    ${flags.length?`<div class="notice" style="margin-top:12px">${html(flags[0])} ${button('files','View checks','','link')}</div>`:''}
    <div class="btm">${button('metadata','Edit details','pencil')}${button('move','Move','folder')}${button('collect','Collection','plus')}${r.kind==='model'?button('inspect','Inspect in Blender','scan-line','',s.meta.tools?'':'disabled'):''}</div>`
  }else if(s.tab==='materials'){
    const palette=preview.currentPalette(r.id),rendered=d.outputs.find(m=>m.role==='render')
    const mats=info.materialList?.length?info.materialList:latest?.materialList||display?.materialList||[]
    const previewOnly=!info.materialList?.length&&!latest?.materialList?.length&&mats.length
    body=`<div class="row between"><strong>${mats.length||info.materials||0} materials</strong><small>${previewOnly?'Display model':latest&&!info.materialList?.length?'Blender inspection':'Selected source'}</small></div>
    ${s.meta.tools&&r.kind==='model'?`<div class="btm">${button('render',rendered?'Render another still…':'Blender material preview…','swatch-book')}${rendered&&[...d.outputs,...d.members].some(t=>t.role==='thumb')?button('savedCard','Saved thumbnail','eye'):''}</div>`:''}
    ${rendered?`<p class="muted">Cycles · ${rendered.report.still.side} px · ${rendered.report.still.samples} samples · ${html(rendered.report.still.angle)}${rendered.report.status==='review'?' · Check missing resources':''}</p>`:''}
    ${palette?`<div class="notice" style="margin-top:9px">${palette.enabled?'Showing Blender viewport colours for '+palette.names.size+' matching materials.':'Showing saved GLB colours.'} Switch in the layer menu. Swatches approximate the original shaders.</div>`:''}
    <div class="block">${mats.map((m,i)=>{
      let colour=''
      const rgba=palette?.source.get(m.name)?.viewport||m.colour
      if(Array.isArray(rgba))colour=`background:radial-gradient(circle at 30% 22%,#ffffff50,transparent 45%,#0007),rgb(${rgba.slice(0,3).map(v=>Math.round(Math.min(Math.max(0,Number(v)),1)**(1/2.2)*255)).join(',')})`
      return `<div class="meta-row"><span class="swatch" style="${colour}"></span><div><strong>${html(m.name||'Material '+(i+1))}</strong>
      <div class="muted">${html([m.nodes!=null?m.nodes+' nodes':'',m.texture!=null?'Texture '+m.texture:'',m.doubleSided?'Two-sided':'',m.alpha].filter(Boolean).join(' · '))}</div></div></div>`
    }).join('')||'<p class="muted">No material list recorded. Inspect the asset in Blender to read native slots.</p>'}</div>
    <div class="btm">${r.kind==='model'?button('inspect','Inspect in Blender','scan-line')+button('material','Material variation','paintbrush'):''}</div>`
  }else if(s.tab==='history'){
    body=`<div class="row between compact"><strong>${d.history.length} revision${d.history.length===1?'':'s'}</strong>${button('version','Add version','plus')}</div>
      <div style="margin-top:10px">${d.history.map(v=>`<button class="historyItem ${v.id===r.id?'on':''}" data-act="selectRev" data-rev="${v.id}" aria-pressed="${v.id===r.id}"><div><strong>${v.seq} · ${html(v.label)}</strong><small>${html(v.ext.toUpperCase())} · ${v.generated?'Derivative':v.ext==='blend'?'Native BLEND':'Source'} · ${date(v.date)}${v.base?' · from r'+d.history.find(t=>t.id===v.base)?.seq:''}</small></div>${v.id===a.current?'<span class="badge">Current</span>':''}</button>`).join('')}</div>
      <div class="btm">${a.current!==r.id?button('current','Make current','check','emphasis'):''}${d.history.length>1?button('compare','Compare','layers'):''}${button('drag','Send once','external-link')}${button('edit','Edit copy','pencil')}</div>
      <div class="btm">${button('previousDetails','Previous details','history','link')}</div>
      ${d.work.filter(w=>['edit','copy'].includes(w.role)).map(w=>`<div class="block"><strong>Working copy</strong> · ${date(w.created)}
      <div class="muted">${html(w.entry)}${w.captured?' · Captured':''}</div><div class="btm">${button('work','Show files','folder','','data-work="'+w.id+'"')}${button('capture','Capture edits','plus','','data-work="'+w.id+'"')}</div></div>`).join('')}
      <div class="block"><h3>Activity for this revision</h3>
      ${r.recipe.report?button('recipe','View conversion report','file-text','link'):''}
      ${d.receipts.map((t,i)=>`<div style="margin-top:8px">${button('receipt',t.role,'file-text','link','data-i="'+i+'"')} <small>${date(t.date)}</small></div>`).join('')||'<p class="muted">No transfers or verification reports yet.</p>'}</div>`
  }else{
    const orig=d.members.filter(m=>['entry','dependency','companion'].includes(m.role))
    body=`<div class="row between compact"><strong>${orig.length} captured file${orig.length===1?'':'s'}</strong>${button('verify','Verify now','check')}</div>
    ${orig.map(m=>`<div class="block"><b>${html(m.rel)}</b><p class="muted">${html(m.role)} · ${size(m.bytes)} · ${m.problem?'Check required':'Verified '+date(m.verified)}</p><details><summary>SHA-256</summary><p style="user-select:text">${m.hash}</p></details></div>`).join('')}
    ${info.validation?`<div class="block"><strong>glTF validation</strong><p>${html(info.validation.skipped||info.validation.errors+' errors · '+info.validation.warnings+' warnings')}</p>${button('validation','Read validator report','file-text','link')}${r.ext==='glb'&&info.validation.messages?.some(m=>m.code==='MESH_PRIMITIVE_GENERATED_TANGENT_SPACE')?button('tangents','Prepare GLB with tangents…','layers','link'):''}</div>`:''}
    <div class="block"><strong>Dependency review</strong>
    <p class="muted">${d.edges.length?d.edges.length+' references found.':'No external references detected. '}Checks cover supported references. Host requirements may still apply.</p></div>
    ${d.edges.slice(0,80).map(e=>`<p class="${['resolved','embedded'].includes(e.state)?'muted':'warn'}">${html(e.kind)} · ${html(e.state)} · ${html(e.resolved||e.ref)}</p>`).join('')}
    ${flags.length?`<div class="notice" style="margin-top:10px">${flags.map(t=>html(t)).join('<br>')}</div>`:''}
    <div class="block"><dl>${pair('Source clips',clips.join(', '))}${pair('Display clips',proxyClips.join(', '))}${pair('Blender writer',info.writer)}${pair('Sealed',r.seal)}${pair('Original hash',r.legacy)}</dl></div>
    <div class="btm">${button('fileReport','File report','file-text')}${r.state==='incomplete'?button('relink','Locate missing files…','link','emphasis'):''}${button('resolve','Add repaired package','folder-plus')}${button('verify','Verify','check')}</div>`
  }
  panel.innerHTML=body;panel.scrollTop=0
}

async function archive(){
  if(!s.selected.size)return
  const items=chooseAll(),value=s.scope!=='archived'&&!s.detail?.asset.archive,label=items.length>1?items.length+' assets':s.detail.asset.name
  const pos=[...s.rows].find(([i,r])=>r.id===s.id)?.[0]||0
  const act=async()=>{
    let saved
    try{saved=await call('edit',{action:'archive',items,value})}catch(e){
      toast((value?'Archive':'Restore')+' was not confirmed. '+e.message,[['Retry',act],['Refresh',()=>reload({keep:true,scroll:true})]],true);return
    }
    await reload({near:pos,scroll:true});scroller.focus({preventScroll:true})
    const undo=async()=>{
      await call('edit',{action:'archive',items:saved.items,value:!value})
      await navigate({scope:value?'all':'archived'},{id:items[0].id,pinned:true,reveal:true,meta:true})
      toast('Change undone. All files kept.')
    }
    toast(value?label+' archived. No files deleted.':label+' restored to the library.',[['Undo',undo],[value?'View archived':'Show asset',()=>navigate({scope:value?'archived':'all'},{id:items[0].id,pinned:true,reveal:true,meta:true})]])
  }
  if(items.length>1)confirmAction((value?'Archive ':'Restore ')+label+'?',value?'The selected assets will leave active views. Originals, dependencies and every version will be kept.':'The same records will return to their categories.',value?'Archive':'Restore',act)
  else await act()
}
async function star(row=s.detail.asset){
  await call('edit',{action:'star',id:row.id,generation:row.generation,value:!row.star})
  await reload({keep:true,scroll:true})
}
function single(){
  if(!s.detail)return
  s.selected.clear();s.selected.set(s.detail.asset.id,headerRow(s.detail.asset));paintSelection();counts()
}
function tab(which,focus=false){s.tab=which;drawTab();if(focus)$('tab-'+s.tab).focus()}
const ctx={s,tab,reload,navigate,archive,star,chooseAll,sidebar,query,folderOptions:allFolderOptions,pathOf,persist,inspect,single}
const w=workflows(ctx)
async function action(k,b){
  if(['details','materials','history','files'].includes(k)){tab(k,true);return}
  if(k==='selectRev')return inspect(s.id,b.dataset.rev,'history')
  if(k==='reset')return navigate()
  if(k==='archive')return archive()
  if(k==='single')return single()
  if(k==='star')return star()
  if(k==='more')return w.cardMenu(b)
  if(k==='export')return w.exportMenu(b)
  if(k==='recipe')return report('Conversion report','The selected version is a derivative.',s.detail.revision.recipe.report)
  if(k==='receipt'){const receipt=s.detail.receipts[Number(b.dataset.i)];return report('Activity report',receipt.role+' · '+date(receipt.date),receipt.report)}
  if(k==='validation')return report('Khronos glTF validation',s.detail.asset.name+' · revision '+s.detail.revision.seq,s.detail.revision.info.validation)
  if(k==='fileReport')return report('Package and dependency report',s.detail.asset.name+' · revision '+s.detail.revision.seq,{revision:s.detail.revision,edges:s.detail.edges,members:s.detail.members,representations:s.detail.outputs})
  return w.action(k,b)
}
document.addEventListener('click',safe(async e=>{
  const b=e.target.closest('[data-act]')
  if(b&&!b.closest('dialog'))await action(b.dataset.act,b)
}))
$('sidebar').onclick=safe(async e=>{
  let el=e.target.closest('[data-scope],[data-dir],[data-set],[data-saved]')
  if(!el)return
  const {scope,dir,set,saved}=el.dataset
  if(scope)return navigate({scope})
  if(set)return navigate({set})
  if(saved){
    const conf=s.meta.saved.find(i=>i.id===saved).query
    return navigate(conf)
  }
  if(e.target.closest('.more'))return w.folderMenu(e.target.closest('button'),dir)
  if(e.target.closest('.arrow')){
    if(s.open.has(dir))s.open.delete(dir);else s.open.add(dir);sidebar();persist();return
  }
  s.open.add(dir);return navigate({folder:dir})
})
$('sidebar').oncontextmenu=e=>{
  e.preventDefault()
  const el=e.target.closest('[data-dir],[data-set],[data-saved]')
  if(!el)return
  if(el.dataset.dir)return w.folderMenu(e,el.dataset.dir)
  const id=el.dataset.set||el.dataset.saved
  menu(e,[[el.dataset.set?'Remove collection':'Remove saved search','x',()=>w.removeSet(id,!!el.dataset.set)]])
}
$('addFolder').onclick=()=>w.folder('');$('addSet').onclick=()=>w.setDialog()
$('settings').onclick=safe(()=>w.settings());$('filters').onclick=()=>w.filters()
$('jobs').onclick=safe(()=>w.jobs());$('activity').onclick=safe(()=>w.jobs())
$('import').onclick=()=>w.importMenu($('import'))
$('studio').onclick=()=>w.studioMenu($('studio'))
$('apps').onclick=()=>w.integrationMenu($('apps'))
$('tabs').onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight'].includes(e.key))return
  const order=['details','materials','history','files'];tab(order[(order.indexOf(s.tab)+(e.key==='ArrowRight'?1:3))%4],true)
}
bar.oninput=()=>{
  clearTimeout(searchTimer);$('clearSearch').hidden=!bar.value
  searchTimer=setTimeout(safe(()=>reload({meta:false})),120)
}
$('clearSearch').onclick=()=>{bar.value='';bar.oninput();bar.focus()}
$('sort').onchange=safe(async e=>{s.sort=e.target.value;persist();await reload({meta:false,keep:true})})
for(const k of ['grid','list'])$(k+'Btn').onclick=()=>{
  s.view=k;persist();filters();grid.replaceChildren()
  const i=[...s.rows.values()].find(r=>r.id===s.id)?.index
  if(i!==undefined)scrollToIndex(i);else paint()
}
$('scale').oninput=()=>{scaleSet=true;queuePaint();persist()}
window.addEventListener('resize',()=>{if(!scaleSet){$('scale').value=autoScale();queuePaint()}})
new ResizeObserver(queuePaint).observe(scroller)
scroller.addEventListener('scroll',queuePaint,{passive:true})
// Scrolling one wheel notch should move the same distance in a large collection.
let wheelTarget=0,wheelTrack=-1
scroller.addEventListener('wheel',e=>{
  if(e.ctrlKey||!e.deltaY||!e.cancelable||!grid.style.overflow)return
  const v=viewport()
  if(v.scale===1)return
  e.preventDefault()
  const step=e.deltaMode===1?16:e.deltaMode===2?v.visible:1
  if(scroller.scrollTop!==wheelTrack||Math.abs(wheelTarget-v.top())>v.scale)wheelTarget=v.top()
  wheelTarget=Math.max(0,Math.min(v.extent,wheelTarget+e.deltaY*step))
  v.seek(wheelTarget);wheelTrack=scroller.scrollTop
},{passive:false})
grid.onclick=safe(async e=>{
  const c=e.target.closest('.card');if(!c)return
  const row=s.rows.get(Number(c.dataset.index));if(!row)return
  if(e.target.closest('.star'))return star(row)
  scroller.focus({preventScroll:true});await choose(row,{add:e.ctrlKey,range:e.shiftKey})
})
grid.ondblclick=safe(async e=>{
  const c=e.target.closest('.card')
  if(!c||e.target.closest('.star'))return
  if(c.dataset.id!==s.detail?.asset.id)await choose(s.rows.get(Number(c.dataset.index)))
  if(!$('stage').classList.contains('expanded'))$('expand').click()
})
grid.oncontextmenu=safe(async e=>{
  e.preventDefault()
  const c=e.target.closest('.card');if(!c)return
  if(!s.selected.has(c.dataset.id))await choose(s.rows.get(Number(c.dataset.index)))
  w.cardMenu(e)
})
scroller.onkeydown=safe(async e=>{
  let ix=[...s.rows.values()].find(r=>r.id===s.id)?.index??0
  const keys={ArrowRight:1,ArrowLeft:-1,ArrowUp:-s.cols,ArrowDown:s.cols,Home:-ix,End:s.total-1-ix}
  if(Object.hasOwn(keys,e.key)&&s.total){
    e.preventDefault();const j=Math.min(s.total-1,Math.max(0,ix+keys[e.key]))
    const ticket=browseId
    await loadPage(Math.floor(j/s.limit)*s.limit)
    if(ticket!==browseId||!s.rows.has(j))return
    scrollToIndex(j)
    return choose(s.rows.get(j),{range:e.shiftKey})
  }
  if(e.key==='Delete'&&s.detail&&s.scope!=='archived'){
    e.preventDefault();if(s.selected.size>1)return archive()
    return confirmAction('Archive '+s.detail.asset.name+'?','All files and every version will be kept. You can restore this asset from Archived.','Archive',archive)
  }
  if(e.key==='Enter'&&s.detail){e.preventDefault();$('expand').click()}
  if((e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')&&s.detail){e.preventDefault();w.cardMenu(grid.querySelector('.selected')||scroller)}
  if(e.key===' '&&s.detail){e.preventDefault();await star()}
})
document.addEventListener('keydown',e=>{
  if($('modal').open)return
  if(e.key==='Escape'){
    if(!$('menu').hidden)closeMenu(true)
    else if($('stage').classList.contains('expanded'))$('expand').click()
    else if(s.selected.size>1)single()
    else if(bar.value)$('clearSearch').click()
  }
  if(e.ctrlKey&&['k','f'].includes(e.key.toLowerCase())){e.preventDefault();bar.focus();bar.select()}
  if(e.ctrlKey&&e.key.toLowerCase()==='i'){e.preventDefault();$('import').click()}
  if(e.altKey&&e.key.toLowerCase()==='a'&&s.detail){e.preventDefault();$('archive').focus()}
  if(e.key==='F2'&&s.detail&&!e.target.matches('input,textarea')){e.preventDefault();w.action('metadata')}
})
grid.addEventListener('dragstart',e=>{
  const c=e.target.closest('.card');if(!c)return
  const r=s.rows.get(Number(c.dataset.index))
  if(w.dragReady(r)){e.preventDefault();return}
  const ids=s.selected.has(r.id)?chooseAll():[headerRow(r)]
  dragging={items:ids};e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-asset-library',r.id)
  toast('Drop on a category to move. Use Send once to prepare an external drag.')
})
$('tree').addEventListener('dragstart',e=>{
  const el=e.target.closest('[data-dir]');if(!el)return
  dragging={dir:el.dataset.dir};e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('application/x-asset-library',el.dataset.dir)
})
const clearDrop=()=>{for(const el of document.querySelectorAll('.drop'))el.classList.remove('drop');$('dropZone').hidden=true}
document.addEventListener('dragover',e=>{
  e.preventDefault()
  const el=e.target.closest('[data-dir],[data-scope=all]')
  if(dragging){clearDrop();el?.classList.add('drop');e.dataTransfer.dropEffect=el?'move':'none'}
  else if(e.dataTransfer.types.includes('Files')&&!$('modal').open){e.dataTransfer.dropEffect='copy';$('dropZone').hidden=false}
})
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)clearDrop()})
document.addEventListener('dragend',()=>{dragging=null;clearDrop()})
document.addEventListener('drop',e=>{
  e.preventDefault();clearDrop()
  if($('modal').open)return
  const el=e.target.closest('[data-dir],[data-scope=all]'),folder=el?.dataset.dir||''
  const data=dragging;dragging=null
  if(data&&el)w.moveDrop(data,folder).catch(showError)
  else if(e.dataTransfer.files.length)w.drop([...e.dataTransfer.files],el?folder:s.folder).catch(showError)
})
window.addEventListener('preview-card',e=>{
  const {id,rev}=e.detail
  const r=[...s.rows.values()].find(t=>t.id===id&&t.current===rev)
  const img=r&&$('row-'+id)?.querySelector('.thumb img'),url=preview.cardImage(rev)
  if(img&&url){img.title='Preview with Blender viewport colours';img.classList.remove('wide');img.src=url}
})
window.addEventListener('thumb-ready',e=>{
  const r=[...s.rows.values()].find(t=>t.id===e.detail.id&&t.current===e.detail.rev)
  if(r){r.thumb=true;$('row-'+r.id)?.remove();queuePaint()}
})
window.addEventListener('clear-cards',()=>preview.forgetCard())
let latestCheck
function updateCheck(checking,error){
  const badge=$('catalogStatus')
  badge.textContent=error?'Recovery required · Read only':checking?'Checking catalogue · Browse only':''
  badge.hidden=!badge.textContent;badge.title=error||''
  for(const k of ['archive','import','studio','apps','addFolder'])if($(k))$(k).disabled=!!checking||!!error
}
const progress=new Map()
window.library.onProgress(e=>{
  if(e.startup){
    latestCheck=e;if(s.meta){s.meta.checking=!!e.checking;s.meta.locked=e.error||null}updateCheck(e.checking,e.error)
    if(e.error)toast(e.error,[['Settings',w.settings]],true)
    else if(e.isolated)toast('Earlier unfinished operations were isolated.',[['Activity',w.jobs]])
    return
  }
  if(e.recovery){
    if(s.meta)s.meta.schedule=e.recovery
    if(e.finishedRecovery&&e.recovery.error)toast('Scheduled backup failed. '+e.recovery.error,[['Backups',w.backups]],true)
    return
  }
  if(e.previewReady){
    preview.forgetCard(e.rev)
    const r=[...s.rows.values()].find(t=>t.id===e.asset&&t.current===e.rev)
    if(r){r.canPreview=true;const el=$('row-'+r.id);if(el)preview.requestThumbnail(r,el)}
    if(e.rev===s.rev)inspect(s.id,s.rev,s.tab).catch(showError)
    return
  }
  if(e.finished){
    progress.delete(e.id)
  }else progress.set(e.id,e)
  const current=[...progress.values()].find(v=>v.stage!=='Waiting')||[...progress.values()][0]
  $('jobs').classList.toggle('on',!!current);$('activity').classList.toggle('busy',!!current)
  $('activity').textContent=current?current.stage+' · '+current.subject+(current.total?' · '+Math.floor(current.progress/current.total*100)+'%':''):''
  if($('joblist'))w.updateJobs()
})
window.library.onError(showError)
async function start(){
  s.about=await call('about');s.meta=await call('overview');initialize();sidebar();await reload({meta:false})
  updateCheck(latestCheck?.checking??s.meta.checking,latestCheck?.error||s.meta.locked)
  document.body.dataset.ready='true'
  if(s.meta.schedule?.error)toast('Scheduled backup needs attention. '+s.meta.schedule.error,[['Backups',w.backups]],true)
  if(s.meta.storageWarning)toast(s.meta.storageWarning,[],true)
  else if(s.meta.recovery?.length||s.meta.jobs.some(j=>j.state==='interrupted'))toast('An earlier operation was interrupted. Review Activity.',[['Activity',w.jobs]])
  if(!$('catalogStatus').textContent)w.checkInbox(false).catch(()=>{})
  let checkingInbox=false
  setInterval(async()=>{
    if(checkingInbox||$('catalogStatus').textContent)return
    checkingInbox=true
    try{
      await w.checkInbox(true).catch(()=>{})
      const entries=await call('receipts')
      if(entries.length){const first=entries[0];if(!first.error){toast(first.target+' · '+first.status);if(s.rev===first.rev)await inspect(s.id,s.rev,s.tab)}}
    }catch{}finally{checkingInbox=false}
  },6500)
}
start().catch(showError)

