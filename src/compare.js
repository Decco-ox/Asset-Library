import {html,media,call,safe,dialog,button,select,number,size,check,date} from './dom.js'
import {comparisonStill} from './preview.js'
const readings=d=>d.receipts.find(t=>t.role==='inspect'&&t.report?.info)
const fmt=x=>x==null?'Unknown':Array.isArray(x)?x.map(m=>typeof m==='string'?m:m?.name??JSON.stringify(m)).join(', ')||'None':typeof x==='object'?JSON.stringify(x):number(x)
const roles=['entry','dependency','companion']
const tag=r=>r.recipe.generated?'Derivative':r.ext==='blend'?'Native BLEND':'Source'
function heading(d,i){
  const r=d.revision
  return `<div class="revision-preview">
    <div class="revision-caption"><b>r${r.seq} · ${html(r.label)}</b><small>${html(r.ext.toUpperCase())} · ${tag(r)}${d.asset.current===r.id?' · Current':''}</small></div>
    <div class="revision-image" data-compare="${i}">Loading preview…</div>
    <div class="row between"><small>${html(date(r.date))} · ${size(r.bytes)}</small>${i?button('switchRevision','Select r'+r.seq,'history','link'):'<small>Selected</small>'}</div></div>`
}
async function poster(d,box,signal){
  const r=d.revision,a=d.asset,src=[...d.outputs,...d.members].find(m=>['thumb','render'].includes(m.role))
  const img=new Image();img.alt=a.name+' · r'+r.seq
  try{
    if(src||r.kind==='image')img.src=media(a.id,r.id,src?.role==='render'?'render':src?'thumb':'image')
    else img.src=await comparisonStill(d,signal)
    await img.decode()
    if(!signal.aborted&&box.isConnected)box.replaceChildren(img)
  }catch{if(box.isConnected)box.textContent='No saved preview for r'+r.seq}
}
function differences(d,e){
  const a=d.revision,b=e.revision,one=readings(d),two=readings(e)
  const useBlender=one&&two&&one.report.blender===two.report.blender
  const first=useBlender?one.report.info:a.info,second=useBlender?two.report.info:b.info
  const origin=useBlender?'Blender '+one.report.blender+' readbacks on both sides':'Recorded source measurements. Counts can vary between readers'
  const rows=[]
  const add=(key,x,y)=>{if(x==null&&y==null)return;rows.push([key,fmt(x),fmt(y),JSON.stringify(x)!==JSON.stringify(y)])}
  add('Entry',a.entry,b.entry);add('Dependencies',a.state,b.state)
  for(const [k,label] of Object.entries({objects:'Objects',meshes:'Meshes',vertices:'Vertices',triangles:'Triangles',uvSets:'UV maps',parents:'Parent links',modifiers:'Modifiers',shapeKeys:'Shape keys',materials:'Materials',slots:'Material slots',images:'Images',bones:'Bones',rigs:'Rigs',skinMeshes:'Skinned meshes',actions:'Animation clips',fps:'Frames / second',start:'First frame',end:'Last frame',units:'Units'}))add(label,first[k],second[k])
  const names=info=>(info.materialList||[]).map(t=>t.name||t).filter(t=>typeof t==='string').sort()
  const x=names(first),y=names(second)
  if(x.length&&y.length)add('Distinct material names',x.filter(n=>!y.includes(n)).slice(0,48),y.filter(n=>!x.includes(n)).slice(0,48))
  const fingerprints=[]
  if(useBlender)for(const [k,label] of Object.entries({geometry:'Geometry',uv:'UVs',materials:'Materials',images:'Images',hierarchy:'Hierarchy',bones:'Skeleton',skin:'Weights',curves:'Animation',shape:'Shapes',evaluated:'Evaluated mesh'})){
    const l=first.fingerprints?.[k],r=second.fingerprints?.[k]
    if(l&&r)fingerprints.push(`<span class="badge ${l===r?'':'issue'}">${label} · ${l===r?'match':'changed'}</span>`)
  }
  const files=t=>new Map(t.members.filter(m=>roles.includes(m.role)).map(m=>[m.rel,m.hash]))
  const left=files(d),right=files(e)
  const changed=Array.from(new Set([...left.keys(),...right.keys()])).filter(n=>left.get(n)!==right.get(n))
  const saved=d=>[...d.outputs,...d.members].find(t=>['render','thumb'].includes(t.role))?.hash
  const shared=saved(d)&&saved(d)===saved(e)
  return `<p class="muted">${shared?'These revisions share a saved thumbnail. ':''}${html(origin)}. ${a.source===b.source?'Identical source package.':'Different source packages.'} A preview or equal count cannot prove full fidelity.</p>
   ${fingerprints.length?'<div class="compare-fingerprints">'+fingerprints.join('')+'</div>':''}
   <table class="comparison"><thead><tr><th>Property</th><th>r${a.seq} · ${html(a.ext.toUpperCase())}</th><th>r${b.seq} · ${html(b.ext.toUpperCase())}</th></tr></thead><tbody>
   ${rows.map(([label,m,n,delta])=>`<tr class="${delta?'changed':'same'}"><th scope="row">${html(label)}</th><td>${html(m)}</td><td>${html(n)}</td></tr>`).join('')}</tbody></table>
   <details><summary>${number(changed.length)} changed source files</summary>${changed.slice(0,150).map(n=>`<p>${html(n)} · ${!left.has(n)?'only r'+b.seq:!right.has(n)?'only r'+a.seq:'different content'}</p>`).join('')}${changed.length>150?'<p>Showing the first 150 changes.</p>':''}</details>`
}
export function compareVersions(d,inspect,tools){
  const r=d.revision,id=d.asset.id
  const entries=d.history.filter(t=>t.id!==r.id).map(t=>[t.id,'r'+t.seq+' · '+t.label+' · '+t.ext.toUpperCase()])
  let controller
  dialog({title:'Compare revisions',wide:true,ok:null,cancel:'Close',body:`<div class="row between">${select('other','Compare r'+r.seq+' with',entries,r.base||entries[0][0])}${check('changed','Changes only',false)}</div><div id="compareResults"></div>`,
    afterClose:()=>controller?.abort(),setup(form,close){
      const out=form.querySelector('#compareResults'),el=form.elements.other,change=form.elements.changed
      change.onchange=()=>out.classList.toggle('difference-only',change.checked)
      el.onchange=safe(async()=>{
        controller?.abort();controller=new AbortController()
        const signal=controller.signal
        out.textContent='Reading version details…'
        const [a,b]=await Promise.all([r.id,el.value].map(rev=>call('detail',{id,rev})))
        if(signal.aborted)return
        out.innerHTML=`<div class="compare-pair">${heading(a,0)}${heading(b,1)}</div>${differences(a,b)}
          ${tools&&a.revision.kind==='model'&&b.revision.kind==='model'?button('inspectBoth','Inspect both in Blender','scan-line'):''}`
        change.onchange()
        for(const [i,v] of [a,b].entries())poster(v,out.querySelector('[data-compare="'+i+'"]'),signal)
      })
      form.onclick=safe(async e=>{
        const btn=e.target.closest('[data-act]');if(!btn)return
        if(btn.dataset.act==='switchRevision'){close();return inspect(id,el.value,'history')}
        if(btn.dataset.act!=='inspectBoth')return
        const signal=controller.signal;el.disabled=btn.disabled=true
        try{
          for(const rev of [r.id,el.value]){
            if(signal.aborted)return
            btn.textContent='Inspecting r'+d.history.find(t=>t.id===rev).seq+'…'
            await call('studio',{asset:id,rev,mode:'Inspect'})
          }
          if(!signal.aborted)await el.onchange()
        }finally{el.disabled=btn.disabled=false;btn.textContent='Inspect both in Blender'}
      })
      el.onchange()
    }})
}

