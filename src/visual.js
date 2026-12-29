import {call,html,dialog,media,safe,number} from './dom.js'
// Three colour channels per 8x8 cell and a contrast-normalised luminance map.
export function descriptor(rgba){
  const cells=new Uint8Array(256),luma=new Float32Array(64)
  let mean=0
  for(let i=0;i<64;i++){
    const x=(i%8)*6,y=Math.floor(i/8)*6
    for(let c=0;c<3;c++){
      let value=0
      for(let j=0;j<6;j++)for(let k=0;k<6;k++)value+=rgba[4*((y+j)*48+x+k)+c]
      cells[3*i+c]=Math.round(value/36)
    }
    luma[i]=cells[3*i]*.213+cells[3*i+1]*.715+cells[3*i+2]*.072;mean+=luma[i]/64
  }
  const sd=Math.max(12,Math.sqrt(luma.reduce((sum,l)=>sum+(l-mean)**2,0)/64))
  for(let i=0;i<64;i++)cells[192+i]=Math.round(Math.max(0,Math.min(255,128+49*(luma[i]-mean)/sd)))
  return cells
}
export function distance(a,b){
  let colour=0,shape=0
  for(let i=0;i<192;i++)colour+=(a[i]-b[i])**2
  for(let i=192;i<256;i++)shape+=(a[i]-b[i])**2
  return Math.sqrt(.55*colour/192+.45*shape/64)
}
const url=r=>media(r.id,r.rev,'thumb')+'?visual='+r.token
async function decode(r,signal){
  const response=await fetch(url(r),{signal})
  if(!response.ok||Number(response.headers.get('Content-Length'))>20*1024**2){await response.body?.cancel();throw Error('No suitable card image')}
  const blob=await response.blob();signal.throwIfAborted()
  const pic=await createImageBitmap(blob,{resizeWidth:144,resizeQuality:'medium'})
  try{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=48
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    ctx.fillStyle='#77777a';ctx.fillRect(0,0,48,48)
    const s=48/Math.max(pic.width,pic.height)
    ctx.drawImage(pic,(48-pic.width*s)/2,(48-pic.height*s)/2,pic.width*s,pic.height*s)
    return descriptor(ctx.getImageData(0,0,48,48).data)
  }finally{pic.close()}
}
async function features(item,batch,signal){
  if(item.values)return Uint8Array.from(atob(item.values),c=>c.charCodeAt(0))
  const data=await decode(item,signal)
  batch.push({token:item.token,values:btoa(String.fromCharCode(...data))})
  return data
}
export function findSimilar(d,navigate){
  const control=new AbortController(),signal=control.signal
  const ranked=[]
  dialog({title:'Find similar',wide:true,ok:null,cancel:'Close',afterClose:()=>control.abort(),body:`<div class="sim-head">
    <img alt="" id="simSeed"><div><strong>${html(d.asset.name)} · r${d.revision.seq}</strong><p class="muted">Local matches by thumbnail colour and shape. Active assets only. Camera angle and backgrounds can affect the order.</p></div></div>
    <div id="simStatus" role="status">Reading card images…</div><div id="simGrid"></div>`,
    setup(form,close){
      const status=form.querySelector('#simStatus'),grid=form.querySelector('#simGrid')
      let hits=0,read=0,skipped=0,warm=0
      const present=(end,disabled)=>{
        status.textContent=(end?'Compared ':'Comparing ')+number(hits)+' card images · '+number(read)+' assets scanned · '+number(warm)+' indexed'+(skipped?' · '+skipped+' unavailable':'')+(disabled?' · index unavailable':'')
        status.dataset.complete=end?'yes':'no'
        const focus=grid.contains(document.activeElement)?document.activeElement?.dataset.match:null
        if(!ranked.length){grid.textContent=end?'No other active assets have a readable card.':'';return}
        grid.innerHTML=ranked.map(r=>`<button type="button" data-match="${html(r.id)}" title="${html(r.name)}"><img src="${html(url(r))}" alt=""><span class="clip">${html(r.name)}</span><small>${html(r.ext.toUpperCase())}${r.score===0?' · Same appearance':''}</small></button>`).join('')
        if(focus)grid.querySelector('[data-match="'+CSS.escape(focus)+'"]')?.focus({preventScroll:true})
      }
      grid.onclick=safe(async e=>{
        const id=e.target.closest('[data-match]')?.dataset.match;if(!id)return
        const match=ranked.find(r=>r.id===id);if(!match)return
        close();await navigate({query:match.name},{id,rev:match.rev,pinned:true,reveal:true})
      })
      async function run(){
        const seed=await call('visual',{action:'seed',id:d.asset.id,rev:d.revision.id})
        signal.throwIfAborted();form.querySelector('#simSeed').src=url(seed)
        const first=[],target=await features(seed,first,signal)
        if(first.length)await call('visual',{action:'store',rows:first})
        let after=0,last=0
        while(!signal.aborted){
          const page=await call('visual',{action:'next',after})
          signal.throwIfAborted();read+=page.scanned;after=page.after
          const batch=[]
          for(const row of page.items){
            signal.throwIfAborted()
            if(row.id===seed.id)continue
            try{
              const vec=await features(row,batch,signal);hits++;if(row.values)warm++
              const score=distance(target,vec)
              if(ranked.length<24||score<ranked.at(-1).score){
                ranked.push({...row,score});ranked.sort((a,b)=>a.score-b.score||a.name.localeCompare(b.name))
                if(ranked.length>24)ranked.pop()
              }
            }catch{signal.throwIfAborted();skipped++}
            if(performance.now()-last>480){present(false,page.disabled);last=performance.now()}
          }
          if(batch.length)await call('visual',{action:'store',rows:batch})
          if(page.end){if(!signal.aborted)present(true,page.disabled);break}
        }
      }
      run().catch(e=>{if(!signal.aborted){status.textContent=e.message;status.classList.add('notice')}})
    }})
}

