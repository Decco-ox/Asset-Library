import lucide from './icons.js'
const additional={
  orbit:'<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4"/>',
  hand:'<path d="M6 12V6a1.7 1.7 0 0 1 3.4 0v4-6.5a1.7 1.7 0 0 1 3.4 0V10 5a1.7 1.7 0 0 1 3.4 0v6-3a1.7 1.7 0 0 1 3.4 0v7a7 7 0 0 1-7 7h-1c-3 0-4.6-1-6-3l-3-5c-1.4-2.4.8-3.8 2.1-2.5L7 14"/>',
  dots:'<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></g>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M10 3l.4-1h3.2l.7 2.3 2.2.9 2.2-1.1 2.2 2.3-1.1 2.2.9 2.1 2.1.6v3l-2.4.6-.9 2.1.9 2-2.1 2-2.2-1.1-2 .8-.6 2.1h-3l-.7-2.4-2.2-.9-2.1 1-2.1-2.2 1.1-2.2-.9-2.1-2.1-.7v-3l2.4-.6.9-2-1-2.1 2.3-2.1 2.2 1.1 2-.8z"/>',
  smallgrid:'<rect x="5" y="5" width="14" height="14" rx="3"/>',
  restore:'<path d="M4 11a8 8 0 1 1 1 6M4 5v6h6M12 8v5l3 2"/>',
  warning:'<path d="M11 4a1 1 0 0 1 2 0l9 16H2zM12 10v4m0 3v.1"/>',
  circlecheck:'<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"/><path d="m7 12 3 3 7-7" stroke="#19241e" stroke-width="2.5"/>',
  export:'<path d="M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5M12 16V3m-5 5 5-5 5 5"/>',
  minimize:'<path d="M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v6l4 2"/>',
  'chevron-up':'<path d="m6 15 6-6 6 6"/>',
  'file-text':'<path d="M6 2h8l5 5v15H6zM14 2v6h5M9 12h7m-7 4h7"/>',
  filter:'<path d="M2 5h20l-8 8v5l-4 2v-7z"/>'
}
export const $=s=>document.getElementById(s)
export const html=s=>String(s??'').replace(/[&<>"']/g,t=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[t]))
export const icon=k=>`<svg aria-hidden="true" viewBox="0 0 24 24">${lucide[k]||additional[k]||lucide.file}</svg>`
export const button=(act,label,glyph='',css='',more='')=>`<button type="button" data-act="${act}" class="${css}" ${more}>${glyph?icon(glyph):''}${html(label)}</button>`
export const field=(k,label,v='',type='text',extra='')=>`<label class="field">${html(label)}<input name="${k}" type="${type}" value="${html(v)}" ${extra}></label>`
export const options=(entries,value)=>entries.map(o=>{const [v,t]=Array.isArray(o)?o:[o,o];return `<option value="${html(v)}" ${String(v)===String(value)?'selected':''}>${html(t)}</option>`}).join('')
export const select=(k,label,entries,v,more='')=>`<label class="field">${html(label)}<select name="${k}" ${more}>${options(entries,v)}</select></label>`
export const check=(k,label,v=false)=>`<label class="check"><input type="checkbox" name="${k}" ${v?'checked':''}>${html(label)}</label>`
export const pair=(k,v)=>v===undefined||v===null||v===''?'':`<dt>${html(k)}</dt><dd>${html(v)}</dd>`
export const number=v=>typeof v==='number'?v.toLocaleString('en-GB'):v
export function size(n){if(!n)return '0 B';const ix=Math.max(0,Math.min(4,Math.floor(Math.log(n)/Math.log(1024))));return number(Number((n/1024**ix).toFixed(ix?1:0)))+' '+['B','KiB','MiB','GiB','TiB'][ix]}
export const date=v=>v?new Date(v).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):''
export const media=(id,v,role)=>'library-media://local/'+encodeURIComponent(id)+'/'+encodeURIComponent(v)+'/'+role
export const call=async(op,q={})=>{const response=await window.library[op](q);if(!response.ok)throw Error(response.message);return response.value}
export const safe=fn=>(...args)=>{try{return Promise.resolve(fn(...args)).catch(showError)}catch(e){showError(e)}}
export function showError(e){console.error(e?.message||e);toast(e?.message||String(e),[],true)}
export const announce=text=>{$('announce').textContent=text}
let toastTimer
export function toast(s,actions=[],error=false){
  clearTimeout(toastTimer)
  const t=$('toast')
  if(!s){t.hidden=true;return}
  t.hidden=false;t.innerHTML=`<span class="${error?'bad':''}">${html(s)}</span>`
  for(const [title,fn] of actions){
    const b=document.createElement('button');b.textContent=title;b.onclick=safe(()=>{toast();return fn()});t.append(b)
  }
  t.insertAdjacentHTML('beforeend',`<button class="bare" aria-label="Dismiss">${icon('x')}</button>`)
  t.lastChild.onclick=()=>toast();announce(s)
  if(!error)toastTimer=setTimeout(()=>{if(!t.matches(':hover,:focus-within'))t.hidden=true},actions.length?13500:5800)
}
let returnFocus
export function closeMenu(focus=false){
  const m=$('menu')
  if(m.hidden)return
  m.hidden=true
  if(focus&&returnFocus?.isConnected)returnFocus.focus()
  returnFocus=null
}
export function menu(target,items){
  const el=$('menu')
  const mouse=typeof target.clientX==='number'&&target.type==='contextmenu'
  returnFocus=mouse?document.activeElement:target
  const b=mouse?{left:target.clientX,bottom:target.clientY}:target.getBoundingClientRect()
  el.innerHTML='';el.hidden=false
  for(const item of items.filter(t=>t!==false&&t!==undefined)){
    if(!item){el.append(document.createElement('hr'));continue}
    if(typeof item==='string'){let s=document.createElement('span');s.className='menuhead';s.textContent=item;el.append(s);continue}
    const [title,glyph,fn,enabled=true]=item
    const btn=document.createElement('button');btn.type='button';btn.setAttribute('role','menuitem');btn.disabled=!enabled
    btn.innerHTML=icon(glyph)+`<span class="clip">${html(title)}</span>`
    btn.onclick=safe(()=>{closeMenu(true);return fn()});el.append(btn)
  }
  el.style.top=Math.min(b.bottom+5,innerHeight-el.offsetHeight-7)+'px'
  el.style.left=Math.max(5,Math.min(b.left,innerWidth-el.offsetWidth-7))+'px'
  const choices=Array.from(el.querySelectorAll('button:not(:disabled)'));choices[0]?.focus()
  el.onkeydown=e=>{
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeMenu(true)}
    if(e.key==='Tab')closeMenu(true)
    if(['ArrowUp','ArrowDown'].includes(e.key)){
      e.preventDefault();e.stopPropagation()
      const i=choices.indexOf(document.activeElement)
      choices[(i+(e.key==='ArrowUp'?-1:1)+choices.length)%choices.length]?.focus()
    }
  }
}
document.addEventListener('pointerdown',e=>{if(!e.target.closest('#menu'))closeMenu()},true)
window.addEventListener('resize',()=>closeMenu())
let dismissDialog
export function dialog({title,body,ok='Save',cancel='Cancel',wide=false,extra='',setup,submit,afterClose}){
  closeMenu();const d=$('modal')
  if(d.open)dismissDialog?.()
  d.className=wide?'wide':''
  const form=document.createElement('form')
  form.innerHTML=`<div class="modalHead"><h2 id="dialogTitle">${html(title)}</h2><button type="button" class="bare" aria-label="Close" data-close>${icon('x')}</button></div>
  <div class="modalBody">${body}</div><div id="modalError" role="alert" hidden></div>
  <div class="modalFoot">${extra}<button type="button" data-close>${html(cancel)}</button>${ok?`<button type="submit" class="primary">${html(ok)}</button>`:''}</div>`
  d.replaceChildren(form);d.showModal()
  let dismissed=false
  const close=()=>{
    if(dismissed||!form.isConnected)return
    dismissed=true;d.oncancel=null;d.onclose=null;dismissDialog=null
    if(d.open)d.close()
    afterClose?.()
  }
  dismissDialog=close
  d.oncancel=e=>{e.preventDefault();close()}
  d.onclose=()=>{if(!d.open)close()}
  form.querySelectorAll('[data-close]').forEach(b=>b.onclick=close)
  const err=form.querySelector('#modalError')
  form.onsubmit=async e=>{
    e.preventDefault()
    const submitBtn=form.querySelector('[type=submit]')
    if(!submitBtn||submitBtn.disabled)return
    submitBtn.disabled=true;const old=submitBtn.textContent;submitBtn.textContent='Working...'
    err.hidden=true
    try{
      const result=await submit?.(Object.fromEntries(new FormData(form)),form,close)
      if(result!==false)close()
    }catch(ex){
      if(!form.isConnected||!d.open)showError(ex)
      else{err.hidden=false;err.textContent=ex.message;announce(ex.message)}
    }finally{submitBtn.disabled=false;submitBtn.textContent=old}
  }
  setup?.(form,close)
  const focus=form.querySelector('[autofocus],input:not([type=checkbox],[type=hidden]),textarea')
  if(focus){focus.focus();if(focus.type==='text')focus.select()}
  return form
}
export function report(title,message,detail){
  dialog({title,body:`<p>${html(message)}</p><pre class="report">${html(typeof detail==='string'?detail:JSON.stringify(detail,null,2))}</pre>`,ok:null,cancel:'Close',wide:true})
}
export function confirmAction(title,message,label,go,extra=''){
  dialog({title,body:`<p>${html(message)}</p>${extra}`,ok:label,submit:async(o,form,close)=>{close();return go(o)}})
}

