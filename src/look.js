import {vp8,webm} from './webm.js'
import * as T from './three/build/three.module.min.js'
import {$,field,select,check,button,dialog,call,toast,showError} from './dom.js'
const factory={background:'Studio',colour:'#4a5158',light:'#ffeed9',angle:0,key:1,fill:1,rim:1,exposure:1.32,seconds:10,direction:1}
let look={...factory},turn=null
const up=new T.Vector3(0,1,0)
const clip=(x,a,b)=>Math.max(a,Math.min(b,Number(x)))
function clean(v){
  const colour=(x,k)=>/^#[a-f0-9]{6}$/i.test(x)?x:factory[k]
  return {background:['Studio','Charcoal','Paper','Custom'].includes(v.background)?v.background:'Studio',colour:colour(v.colour,'colour'),light:colour(v.light,'light'),
    angle:clip(v.angle,-180,180),key:clip(v.key,0,3),fill:clip(v.fill,0,3),rim:clip(v.rim,0,3),exposure:clip(v.exposure,.3,2.5),
    seconds:[5,10,15,20].includes(+v.seconds)?+v.seconds:10,direction:+v.direction===-1?-1:1}
}
const colourFor=k=>({Charcoal:'#25272a',Paper:'#e7e5de',Custom:k.colour})[k.background]
export function applyLook(v){
  const {key,fill,rim,hemisphere}=v.rig
  const angle=look.angle*Math.PI/180
  key.position.set(5,6,4).applyAxisAngle(up,angle);key.color.set(look.light);key.intensity=look.key*2.22
  fill.position.set(-4,3,2).applyAxisAngle(up,angle);fill.intensity=look.fill*1.05
  rim.position.set(1,4,-6).applyAxisAngle(up,angle);rim.intensity=look.rim*2.4
  hemisphere.intensity=look.fill*1.45;v.renderer.toneMappingExposure=look.exposure
  $('scene').style.background=colourFor(look)||''
  v.render()
}
export function editLook(v){
  const slider=(key,label,min,max,step)=>`<label class="field">${label} <output for="light-${key}">${look[key]}</output><input id="light-${key}" type="range" min="${min}" max="${max}" step="${step}" name="${key}" value="${look[key]}"></label>`
  const body=`<div id="lookThumb" class="look-thumb"></div>
    <div class="row">${select('background','Background',['Studio','Charcoal','Paper','Custom'],look.background)}${field('colour','Custom background',look.colour,'color')}${field('light','Key light',look.light,'color')}</div>
    <div class="row">${slider('angle','Light angle',-180,180,5)}${slider('exposure','Exposure',.3,2.5,.02)}</div>
    <div class="row">${slider('key','Key',0,3,.05)}${slider('fill','Fill',0,3,.05)}${slider('rim','Rim',0,3,.05)}</div>
    <div class="row">${select('seconds','Turntable speed',[5,10,15,20].map(n=>[n,n+' seconds per turn']),look.seconds)}${select('direction','Direction',[[1,'Clockwise'],[-1,'Anticlockwise']],look.direction)}</div>
    <p class="muted">Applies to the interactive viewer for this session. Stored materials, cameras and lights stay unchanged.</p>`
  const old={...look};let saved=false
  dialog({title:'Lighting & background',body,ok:'Apply',extra:button('resetLook','Reset','restore','link'),setup:form=>{
    const box=form.querySelector('#lookThumb'),canvas=document.createElement('canvas')
    canvas.width=580;canvas.height=256;box.append(canvas)
    const change=()=>{
      look=clean(Object.fromEntries(new FormData(form)));applyLook(v)
      for(const o of form.querySelectorAll('output'))o.textContent=form.querySelector('#'+o.htmlFor[0]).value
      drawFrame(canvas,v)
    }
    form.oninput=e=>{if(e.target.name==='colour')form.elements.background.value='Custom';change()}
    form.querySelector('[data-act="resetLook"]').onclick=()=>{for(const [k,x] of Object.entries(factory))form.elements[k].value=x;change()}
    change()
  },submit:()=>{saved=true},afterClose:()=>{if(!saved){look=old;applyLook(v)}}})
}
function drawFrame(target,v){
  const ctx=target.getContext('2d'),src=v.renderer.domElement
  const w=target.width,h=target.height,ratio=Math.min(w/src.width,h/src.height)
  let bg=colourFor(look)
  if(!bg){bg=ctx.createRadialGradient(w*.5,h*.54,0,w*.5,h*.54,w*.61);bg.addColorStop(0,'#a2a0a1');bg.addColorStop(1,'#59585b')}
  ctx.fillStyle=bg;ctx.fillRect(0,0,w,h)
  ctx.drawImage(src,(w-src.width*ratio)*.5,(h-src.height*ratio)*.5,src.width*ratio,src.height*ratio)
}
export function isTurning(){return !!turn}
export function stopTurn(abort=true){
  const t=turn;if(!t)return
  turn=null;cancelAnimationFrame(t.raf);$('stopTurn').hidden=true;t.view.controls.enabled=true
  t.aborted=abort
  if(t.record){
    t.view.camera.position.copy(t.saved);t.view.controls.target.copy(t.original);t.view.controls.update()
  }
  t.view.render()
}
export function startTurn(v,d,r,record=false){
  stopTurn()
  if(r.playing)$('play')?.click()
  const btn=$('stopTurn'),cam=v.camera,ctl=v.controls
  const t={view:v,saved:cam.position.clone(),original:ctl.target.clone(),started:performance.now(),frames:0,aborted:false}
  let canvas
  t.record=record
  if(record){
    canvas=document.createElement('canvas')
    const scale=Math.min(960/v.renderer.domElement.width,720/v.renderer.domElement.height,2)
    canvas.width=Math.max(2,2*Math.round(v.renderer.domElement.width*scale/2))
    canvas.height=Math.max(2,2*Math.round(v.renderer.domElement.height*scale/2))
  }
  const target=record?new T.Vector3():ctl.target.clone(),offset=cam.position.clone().sub(ctl.target)
  if(record){
    const sphere=r.box.getBoundingSphere(new T.Sphere())
    const half=T.MathUtils.degToRad(cam.fov*.5)
    const fov=Math.min(half,Math.atan(Math.tan(half)*cam.aspect))
    offset.setLength(sphere.radius*1.065/Math.sin(fov));target.copy(sphere.center)
  }
  ctl.enabled=false;turn=t;r.changed=true
  btn.hidden=false;btn.textContent=record?'Cancel export':'Stop turntable'
  btn.onclick=()=>stopTurn()
  const duration=1000*look.seconds,dir=look.direction
  t.started=performance.now()
  const pose=phase=>{
    cam.position.copy(offset).applyAxisAngle(up,dir*phase*2*Math.PI).add(target)
    ctl.target.copy(target);cam.lookAt(target);v.render()
  }
  if(record){
    const encode=async()=>{
      const fps=24,frames=[],total=fps*look.seconds
      let bytes=0
      for(let k=0;k<total;k++){
        if(turn!==t)return
        pose(k/total);drawFrame(canvas,v)
        const frame=await vp8(canvas,total>300?.83:.9)
        if(turn!==t)return
        frames.push(frame);bytes+=frame.length
        if(bytes>31*1024**2)throw Error('Recording exceeded the size limit. Choose a shorter turn.')
        btn.textContent='Cancel · '+Math.round(100*(k+1)/total)+'%'
      }
      const output=await webm(frames,canvas.width,canvas.height,fps)
      if(turn!==t)return
      stopTurn(false)
      const out=await call('movie',{id:d.asset.id,rev:d.revision.id,bytes:output,frames:total})
      if(out)toast('Turntable saved and verified.',[['Show file',()=>call('reveal',{token:out.token})]])
    }
    encode().catch(e=>{if(turn===t)stopTurn();if(!t.aborted||turn===null)showError(e)})
    return
  }
  const spin=now=>{
    if(turn!==t)return
    pose(Math.max(0,now-t.started)/duration)
    t.raf=requestAnimationFrame(spin)
  }
  spin(t.started)
}
export function recordTurn(v,d,r){
  dialog({title:'Save turntable',body:`<p>Record one ${look.seconds}-second orbit around the full model using the current lighting and shading. Select a new destination after recording.</p><p class="muted">Silent WebM · 24 fps · up to 960 × 720. Keep this window visible. Selecting another asset cancels the capture.</p>`,ok:'Record turntable',
    submit:(values,form,close)=>{close();startTurn(v,d,r,true)}})
}

