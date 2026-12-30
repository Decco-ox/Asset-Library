import {applyLook,editLook,startTurn,isTurning,stopTurn,recordTurn} from './look.js'
import * as T from './three/build/three.module.min.js'
import {releaseScene,prepareScene,fitDistance,setSceneShading,previewMaterialDetails,selectPreview,previewIdentity,relevantLevels,levelSignature,autoPreviewLevel} from './preview-scene.js'
import {needsSwatches,previewSwatches} from './native-colours.js'
import {OrbitControls} from './three/examples/jsm/controls/OrbitControls.js'
import {GLTFLoader} from './three/examples/jsm/loaders/GLTFLoader.js'
import {$,html,icon,media,options,call,announce,menu,dialog,button,select,number,safe,toast} from './dom.js'
const stage=$('stage'),sceneBox=$('scene'),poster=$('poster'),animation=$('animation'),caption=$('viewCaption'),tools=$('viewerTools')
let viewer,serial=0,abort,resource,last,raf=0
const manager=new T.LoadingManager()
manager.setURLModifier(url=>{
  if(!url.startsWith('blob:')&&!/^data:(?:image\/(?:jpeg|png|webp)|application\/octet-stream)[;,]/i.test(url))throw Error('External preview reference requires a packaged copy')
  return url
})
const loader=new GLTFLoader(manager)
const detailBar=$('previewDetail')
function makeView(){
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'high-performance',preserveDrawingBuffer:false})
  const canvas=renderer.domElement
  canvas.setAttribute('aria-label','3D preview. Use arrow keys to rotate, plus and minus to zoom, and Home to fit.')
  canvas.tabIndex=0
  renderer.setPixelRatio(Math.min(devicePixelRatio,1.65))
  renderer.outputColorSpace=T.SRGBColorSpace
  renderer.toneMapping=T.ACESFilmicToneMapping
  renderer.toneMappingExposure=1.32
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(31,1,.005,150)
  const controls=new OrbitControls(camera,canvas)
  controls.enableDamping=false;controls.screenSpacePanning=true;controls.maxDistance=40;controls.minDistance=.16
  const hemisphere=new T.HemisphereLight(0xfffcf5,0xc6c2c8,1.45),lights=[]
  scene.add(hemisphere)
  for(const [x,y,z,color,power] of [[5,6,4,0xffeed9,2.22],[-4,3,2,0xdbeaff,1.05],[1,4,-6,0xe6efff,2.4]]){
    const sun=new T.DirectionalLight(color,power);sun.position.set(x,y,z);scene.add(sun);lights.push(sun)
  }
  // A neutral studio reflection for metal and roughness, generated entirely offline.
  const room=new T.Scene()
  room.background=new T.Color(0x7e7d80)
  for(const [x,y,z,s] of [[4,3,1,5],[-3,4,-2,6],[-2,1,5,3],[1,5,0,9]]){
    const m=new T.Mesh(new T.PlaneGeometry(s,s*.65),new T.MeshBasicMaterial({color:new T.Color(2,2,2),side:T.DoubleSide}))
    m.position.set(x,y,z);m.lookAt(0,0,0);room.add(m)
  }
  const pm=new T.PMREMGenerator(renderer),env=pm.fromScene(room,.035,.1,30)
  scene.environment=env.texture;scene.environmentIntensity=.6;pm.dispose();releaseScene(room)
  const guide=new T.GridHelper(8,32,0xd89055,0xa3a0a2)
  guide.material.transparent=true;guide.material.opacity=.52;guide.material.depthWrite=false;guide.visible=false;scene.add(guide)
  const floor=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({transparent:true,depthWrite:false,
    vertexShader:'varying vec2 p;void main(){p=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec2 p;void main(){vec2 v=(p-.5)*2.;float a=pow(max(0.,1.-dot(v,v)),2.3)*.30;gl_FragColor=vec4(.025,.022,.020,a);}'}))
  floor.rotation.x=-Math.PI/2;floor.visible=false;scene.add(floor)
  sceneBox.append(canvas)
  const render=()=>{if(resource&&canvas.isConnected&&!sceneBox.hidden)renderer.render(scene,camera)}
  const resize=()=>{
    const w=sceneBox.clientWidth,h=sceneBox.clientHeight
    if(!w||!h)return
    renderer.setSize(w,h,false);canvas.style.width='100%';canvas.style.height='100%'
    camera.aspect=w/h;camera.updateProjectionMatrix()
    if(resource&&!resource.changed)fit();else render()
  }
  function fit(){
    if(!resource)return
    const dir=new T.Vector3(.78,.46,1.23).normalize()
    camera.position.copy(dir).multiplyScalar(6);camera.lookAt(0,0,0);camera.updateMatrixWorld()
    camera.position.copy(dir).multiplyScalar(fitDistance(resource.box,camera))
    controls.target.set(0,0,0);controls.update();resource.changed=false;render()
  }
  controls.addEventListener('change',render)
  controls.addEventListener('start',()=>{if(resource)resource.changed=true})
  new ResizeObserver(resize).observe(sceneBox)
  canvas.addEventListener('keydown',e=>{
    if(!resource)return
    const v=camera.position.clone().sub(controls.target),s=new T.Spherical().setFromVector3(v)
    if(e.key==='Home'){fit();return}
    if(e.key==='ArrowLeft')s.theta-=.1;else if(e.key==='ArrowRight')s.theta+=.1
    else if(e.key==='ArrowDown')s.phi+=.1;else if(e.key==='ArrowUp')s.phi-=.1
    else if(['+','='].includes(e.key))s.radius*=.9;else if(e.key==='-')s.radius*=1.1;else return
    e.stopPropagation();e.preventDefault()
    s.makeSafe();camera.position.setFromSpherical(s).add(controls.target);controls.update();resource.changed=true
  })
  canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();clearModel();fallback('3D device lost. Displaying the saved still.')})
  canvas.addEventListener('webglcontextrestored',()=>{if(last)show(last,true)})
  resize()
  const view={renderer,camera,scene,controls,render,resize,fit,floor,guide,rig:{hemisphere,key:lights[0],fill:lights[1],rim:lights[2]}}
  applyLook(view);return view
}
function clearModel(){
  stopTurn()
  cancelAnimationFrame(raf);raf=0
  if(resource){
    resource.mixer?.stopAllAction();resource.mixer?.uncacheRoot(resource.source)
    shade('solid',false);viewer.guide.visible=false
    releaseScene(resource.helper);releaseScene(resource.object);resource=null
    viewer.floor.visible=false;viewer.renderer.renderLists.dispose();viewer.renderer.clear()
  }
  tools.hidden=true;animation.hidden=true;animation.innerHTML='';caption.hidden=true
  $('viewModes').hidden=true;$('viewRole').hidden=true;$('viewRole').removeAttribute('title');detailBar.hidden=true;poster.ondblclick=null
}
function fallback(message){
  sceneBox.hidden=true;poster.hidden=false;tools.hidden=true
  caption.textContent=message;caption.hidden=!message
}
function frame(t){
  if(!resource?.playing)return
  const r=resource
  r.mixer.update(Math.min(.1,Math.max(0,(t-r.last)/1000)));r.last=t
  const range=$('seek');if(range)range.value=1000*r.action.time/Math.max(.001,r.action.getClip().duration)
  viewer.render();if(r.playing)raf=requestAnimationFrame(frame)
}
function bindAnimation(r){
  const clips=r.clips
  if(!clips.length&&!r.hasSkin)return
  animation.hidden=false
  animation.innerHTML=(clips.length?`<button class="bare" id="play" aria-label="Play animation">${icon('play')}</button><select id="clip" aria-label="Animation clip">${options(clips.map((c,i)=>[i,c.name||'Clip '+(i+1)]),0)}</select><select id="speed" title="Playback speed" aria-label="Playback speed"><option value="0.25">¼×</option><option value="0.5">½×</option><option value="1" selected>1×</option><option value="1.5">1.5×</option><option value="2">2×</option></select><button id="loop" type="button" class="bare" title="Loop" aria-label="Loop" aria-pressed="true">↻</button><input id="seek" type="range" min="0" max="1000" value="0" aria-label="Animation position">`:'<span class="grow muted">Skeleton</span>')+(r.hasSkin?`<button class="bare" id="bones" aria-label="Show skeleton" title="Show skeleton" aria-pressed="false">${icon('bone')}</button>`:'')
  if(clips.length){
    r.mixer=new T.AnimationMixer(r.source)
    r.loop=true
    function configure(){
      r.action.setLoop(r.loop?T.LoopRepeat:T.LoopOnce,r.loop?Infinity:1);r.action.clampWhenFinished=true
    }
    r.mixer.addEventListener('finished',()=>{r.playing=false;const el=$('play');if(el){el.innerHTML=icon('play');el.setAttribute('aria-label','Play animation')}})
    $('speed').onchange=e=>{r.mixer.timeScale=Number(e.target.value)}
    $('loop').onclick=e=>{r.loop=!r.loop;e.currentTarget.setAttribute('aria-pressed',String(r.loop));configure()}
    const select=i=>{
      r.mixer.stopAllAction()
      r.action=r.mixer.clipAction(clips[i]);r.action.reset().play();configure();r.mixer.update(0)
      $('seek').title=(clips[i].duration||0).toFixed(2)+' seconds'
      $('seek').value=0;viewer.render()
    }
    select(0);$('clip').onchange=e=>select(Number(e.target.value))
    $('play').onclick=()=>{
      stopTurn();r.playing=!r.playing
      $('play').innerHTML=icon(r.playing?'pause':'play');$('play').setAttribute('aria-label',r.playing?'Pause animation':'Play animation')
      if(r.playing){if(r.action.paused||r.action.time>=r.action.getClip().duration)r.action.reset().play();r.last=performance.now();raf=requestAnimationFrame(frame)}else cancelAnimationFrame(raf)
    }
    $('seek').oninput=e=>{r.action.paused=false;r.action.time=e.target.value/1000*r.action.getClip().duration;r.mixer.update(0);viewer.render()}
  }
  if(r.hasSkin)$('bones').onclick=()=>{
    if(!r.helper){r.helper=new T.SkeletonHelper(r.object);r.helper.material.depthTest=false;r.helper.renderOrder=100;r.helper.visible=false;viewer.scene.add(r.helper)}
    r.helper.visible=!r.helper.visible;$('bones').setAttribute('aria-pressed',r.helper.visible);viewer.render()
  }
}
// Only replace the on-screen card for a matched, uncoloured generated preview.
// Never overwrite the artist's thumbnail or a custom display, even temporarily.
const sessionCards=new Map()
export function cardImage(rev){return sessionCards.get(rev)}
export function forgetCard(rev){if(rev)sessionCards.delete(rev);else sessionCards.clear()}
function cacheViewportCard(d){
  const {id}=d.asset,rev=d.revision.id
  if(d.outputs.find(m=>m.role==='render')?.report.request?.useAsCard||sessionCards.has(rev)||!resource?.palette?.automatic||!resource.palette.enabled)return
  try{
    const cv=viewer.renderer.domElement,t=document.createElement('canvas')
    if(!cv.width||!cv.height)return
    t.width=336;t.height=280
    const scale=Math.min(t.width/cv.width,t.height/cv.height)
    viewer.render()
    t.getContext('2d').drawImage(cv,(t.width-cv.width*scale)/2,(t.height-cv.height*scale)/2,cv.width*scale,cv.height*scale)
    const url=t.toDataURL('image/webp',.93)
    if(url.length>180000||!url.startsWith('data:image/webp;base64,'))return
    if(sessionCards.size>=12)sessionCards.delete(sessionCards.keys().next().value)
    sessionCards.set(rev,url)
    const previewHash=[...d.outputs,...d.members].find(m=>m.role==='preview')?.hash
    if(previewHash)call('saveCard',{id,rev,previewHash,data:url}).catch(()=>{})
    window.dispatchEvent(new CustomEvent('preview-card',{detail:{id,rev}}))
  }catch{ /* Retain the saved thumbnail. */ }
}
function thumbnail(d){
  if(d.members.some(t=>t.role==='thumb')||d.outputs.some(t=>t.role==='thumb'))return
  try{
    const small=document.createElement('canvas');small.width=420;small.height=340
    const cv=viewer.renderer.domElement,ctx=small.getContext('2d'),f=Math.min(small.width/cv.width,small.height/cv.height)
    viewer.render();ctx.drawImage(cv,(420-cv.width*f)/2,(340-cv.height*f)/2,cv.width*f,cv.height*f)
    const {asset:a,revision:r}=d
    call('thumbnail',{id:a.id,rev:r.id,png:small.toDataURL('image/png')}).then(ok=>{
      if(ok)window.dispatchEvent(new CustomEvent('thumb-ready',{detail:{id:a.id,rev:r.id}}))
    }).catch(()=>{})
  }catch{}
}
function setCamera(k){
  stopTurn();if(!viewer)return
  if(k==='fit'){viewer.fit();return}
  const map={orbit:T.MOUSE.ROTATE,pan:T.MOUSE.PAN,zoom:T.MOUSE.DOLLY}
  viewer.controls.mouseButtons.LEFT=map[k]
  for(const b of tools.querySelectorAll('[data-camera]'))if(b.dataset.camera!=='fit')b.setAttribute('aria-pressed',String(k===b.dataset.camera))
}
tools.onclick=e=>{const b=e.target.closest('[data-camera]');if(b)setCamera(b.dataset.camera)}
$('expand').onclick=()=>{
  stage.classList.toggle('expanded');const on=stage.classList.contains('expanded')
  $('expand').innerHTML=icon(on?'minimize':'expand');$('expand').title=on?'Close enlarged preview':'Expand preview'
  $('expand').setAttribute('aria-label',$('expand').title)
  if(on&&last&&!resource&&!tools.hidden)show(last,true)
}
export function clear(){
  serial++;abort?.abort();last=null;clearModel();poster.innerHTML=''
  if(stage.classList.contains('expanded'))$('expand').click()
}
function showLevelButtons(d,r,alternate){
  const choices=relevantLevels(d,alternate)
  detailBar.hidden=alternate||r.clips.length>0||r.hasSkin
  if(detailBar.hidden)return
  const stats=document.getElementById('previewStats')
  stats.textContent=number(r.triangles)+' tris · '+(r.bytes/1048576).toFixed(1)+' MiB'+(r.choice==='auto'?' · '+({basic:'Basic',standard:'Std',full:'Full'}[r.level]):'')
  stats.title='Loaded preview geometry and GLB file size; does not measure frame rate or GPU memory.'
  for(const b of detailBar.querySelectorAll('button')){
    const k=b.dataset.detail,entry=choices[k]
    b.disabled=k==='auto'?!choices.basic&&!choices.standard:k!=='full'&&!entry
    b.setAttribute('aria-pressed',String(k===r.choice))
    b.title=entry?number(entry.report.triangles)+' triangles; '+(entry.bytes/1048576).toFixed(1)+' MiB':k==='full'?'Complete interactive model':k==='auto'?'Choose a saved detail level based on model size and triangles. Never edits the original.':'Build preview detail levels in Studio'
  }
  detailBar.onclick=e=>{
    const b=e.target.closest('[data-detail]')
    if(!b||b.disabled||b.dataset.detail===resource?.choice)return
    const pose={position:viewer.camera.position.clone(),target:viewer.controls.target.clone()}
    show(d,true,alternate,b.dataset.detail,pose).catch(err=>toast(err.message,[],true))
  }
}
export async function show(d,force=false,display=false,level='full',pose=null){
  const {asset:a,revision:r}=d
  const stillImage=d.outputs.find(t=>t.role==='render')
  if(!force&&last?.revision.id===r.id&&previewIdentity(last)===previewIdentity(d)&&levelSignature(last)===levelSignature(d)&&last?.outputs.find(o=>o.role==='render')?.id===stillImage?.id)return
  abort?.abort();abort=new AbortController();const {signal}=abort
  const seq=++serial;last=d;clearModel()
  const thumb=stillImage||d.members.find(i=>i.role==='thumb')||d.outputs.find(t=>t.role==='thumb')
  const image=r.kind==='image'&&['png','jpg','jpeg','bmp','webp','gif'].includes(r.ext)
  const direct=!display&&['glb','gltf'].includes(r.ext)&&r.info.playable
  const proxy=selectPreview(d)
  const choice=level
  if(level==='auto')level=autoPreviewLevel(d,display)
  const selectedLevel=relevantLevels(d,display)[level]
  if(!selectedLevel)level='full'
  poster.hidden=false;poster.innerHTML=icon(r.kind==='model'?'box':'file-text')
  if(thumb||image){
    const pic=new Image();pic.className='poster-img';pic.alt=a.name;pic.draggable=false
    pic.onload=()=>{if(seq===serial){if(pic.naturalWidth>=900&&!image)pic.classList.add('wide');poster.replaceChildren(pic)}}
    pic.src=media(a.id,r.id,image?'image':stillImage?'render':'thumb')+(stillImage?'?v='+stillImage.id:'')
  }
  if(image){fallback('');return}
  if(!proxy&&!direct){fallback(thumb?(stillImage?'Blender · Cycles still':'Saved thumbnail'):r.kind==='model'?'Use Studio to build a 3D preview':'Original stored · No embedded viewer');return}
  const heavy=(direct?r.bytes:proxy?.bytes)>55*1024*1024&&!!thumb
  const still=thumb?.bytes>400000&&!direct
  if(!force&&(heavy||still||stillImage)){
    if(stillImage){$('viewRole').hidden=false;$('viewRole').textContent='Blender · Cycles still'}
    fallback('');caption.hidden=false
    caption.innerHTML=`<button title="Open interactive preview" type="button">${icon('box')}View in 3D${heavy?' · large model':''}</button>`
    caption.querySelector('button').onclick=()=>show(d,true)
    tools.hidden=false;tools.onclick=async e=>{let k=e.target.closest('[data-camera]')?.dataset.camera;if(!k)return;await show(d,true);if(seq+1===serial)setCamera(k)}
    poster.ondblclick=()=>show(d,true);return
  }
  poster.ondblclick=null;tools.onclick=e=>{const b=e.target.closest('[data-camera]');if(b)setCamera(b.dataset.camera)}
  sceneBox.hidden=false;caption.hidden=false;caption.textContent='Loading 3D view...'
  try{
    viewer??=makeView()
    const response=await fetch(media(a.id,r.id,selectedLevel?'lod-'+level:display?'proxy':'scene'),{signal})
    if(!response.ok)throw Error('Check Files or use Studio to build a new display preview.')
    const bytes=await response.arrayBuffer();if(seq!==serial)return
    const native=level==='full'&&needsSwatches(r,proxy,direct)?call('detail',{id:a.id,rev:r.id,viewport:true,previewHash:proxy.hash}).catch(()=>[]):[]
    const [model,raw]=await Promise.all([loader.parseAsync(bytes,''),native])
    if(seq!==serial){releaseScene(model.scene);return}
    let palette=null
    if(raw?.length)try{palette=previewSwatches(model,raw)}catch{ /* The saved preview remains available. */ }
    const {object,bounds,size,factor:s,box}=prepareScene(model.scene)
    if(bounds.isEmpty()){releaseScene(object);throw Error('No visible mesh in this preview')}
    viewer.scene.add(object);viewer.floor.visible=true
    viewer.floor.position.set(0,box.min.y-.012,0);viewer.floor.scale.set(Math.max(.4,size.x*s*.76),Math.max(.4,size.z*s*.8),1)
    let hasSkin=false;object.traverse(t=>{if(t.isSkinnedMesh)hasSkin=true})
    let triangles=0;object.traverse(n=>{if(n.isMesh){const g=n.geometry;triangles+=Math.floor((g.index?.count||g.getAttribute('position')?.count||0)/3)*(n.isInstancedMesh?n.count:1)}})
    resource={object,source:model.scene,box,hasSkin,clips:model.animations,playing:false,display:!direct,originals:new Map(),shading:'solid',sourceSize:size,palette,rev:r.id,level,choice:choice==='auto'?'auto':level,triangles,bytes:bytes.byteLength}
    const savedThumb=!!thumb
    if(savedThumb&&palette?.automatic)palette.set(true)
    viewer.guide.position.y=box.min.y-.016
    $('viewModes').hidden=false
    $('viewRole').textContent=direct?(r.recipe.generated?'Derivative':'Source')+' · '+r.ext.toUpperCase():proxy?.role==='display'?'Custom display':'Preview · GLB'
    if(palette?.enabled)$('viewRole').textContent='GLB preview · Blender swatches'
    const materialDetails=previewMaterialDetails(model,r.ext)
    $('viewRole').title=materialDetails.description
    if(materialDetails.baked&&materialDetails.count&&!direct)$('viewRole').textContent='Preview · Baked colours'
    if(selectedLevel){$('viewRole').textContent='Preview · '+(level==='basic'?'Basic':'Standard');$('viewRole').title='Reduced display only. '+number(selectedLevel.report.triangles)+' triangles. Full and source are unchanged.'}
    $('viewRole').hidden=false
    poster.hidden=true;tools.hidden=false;caption.hidden=true
    viewer.resize();viewer.fit();setCamera('orbit');bindAnimation(resource)
    if(pose){viewer.camera.position.copy(pose.position);viewer.controls.target.copy(pose.target);viewer.controls.update();resource.changed=true;viewer.render()}
    showLevelButtons(d,resource,display)
    if(!display&&level==='full')thumbnail(d)
    if(!savedThumb&&palette?.automatic){
      palette.set(true);$('viewRole').textContent='GLB preview · Blender swatches';viewer.render()
    }
    if(palette){
      cacheViewportCard(d)
      window.dispatchEvent(new CustomEvent('preview-palette',{detail:{rev:r.id}}))
    }
    announce(a.name+' 3D preview ready'+(palette?.enabled?', approximate Blender viewport colours':'')+(model.animations.length?', '+model.animations.length+' animations':''))
  }catch(e){
    if(seq===serial){clearModel();fallback('3D unavailable · '+e.message.slice(0,100));console.warn(e.message)}
  }
}


export function currentPalette(rev){return resource?.rev===rev?resource.palette:null}
function togglePalette(r){
  if(r!==resource||!r.palette)return
  const on=!r.palette.enabled
  r.palette.set(on)
  $('viewRole').textContent=on?'GLB preview · Blender swatches':'Preview · GLB'
  shade('solid')
  window.dispatchEvent(new CustomEvent('preview-palette',{detail:{rev:r.rev}}))
  toast(on?'Blender viewport colours only. Open the original to see its shaders.':'Showing the colours in the saved GLB preview.')
}
function shade(kind,render=true){
  const r=resource;if(!r)return
  setSceneShading(r,kind)
  viewer.floor.visible=kind==='solid'
  if(render)viewer.render()
}
function inspectHierarchy(){
  const scene=resource?.source;if(!scene)return
  const rows=[]
  function branch(n,depth){
    let count=0
    const walk=(el,d)=>{
      const kind=el.isBone?'Bone':el.isSkinnedMesh?'Skinned mesh':el.isMesh?'Mesh':el.type
      const name=el.name||kind+' '+String(++count)
      const morphs=Object.keys(el.morphTargetDictionary||{})
      const notes=[...morphs.length?['Morphs • '+morphs.join(', ')]:[],...el.visible?[]:['Hidden']]
      if(el.geometry)notes.push(number(el.geometry.getAttribute('position')?.count||0)+' vertices')
      if(el.material){const material=resource.originals.get(el)||el.material;notes.push([material].flat().map(m=>m.name||'Unnamed material').join(', '))}
      if(el.isSkinnedMesh)notes.push((el.skeleton?.bones.length||0)+' bones')
      rows.push({name,kind,depth:d,notes:notes.join(' · ')})
      for(const child of el.children)walk(child,d+1)
    }
    walk(n,depth)
  }
  branch(scene,0)
  dialog({title:'Preview hierarchy',body:`<p>${number(rows.length)} nodes in the displayed 3D scene. Native collections and modifier details are available through Blender inspection.</p>
    <label class="field">Find a node<input name="find" type="search"></label><div id="treeOutline"></div>`,wide:true,ok:null,cancel:'Close',setup(form){
    const q=form.querySelector('input'),display=()=>{
      const match=q.value.trim().toLowerCase(),filtered=rows.filter(n=>(n.name+' '+n.kind+' '+n.notes).toLowerCase().includes(match))
      $('treeOutline').innerHTML=filtered.slice(0,600).map(n=>`<div class="outlineItem" style="padding-left:${Math.min(n.depth,14)*15}px"><small>${html(n.kind)}</small><span>${html(n.name)}<br><small>${html(n.notes)}</small></span></div>`).join('')+(filtered.length>600?'<p>Showing the first 600 matches. Refine your search to see more.</p>':filtered.length?'':'<p>No matching nodes.</p>')
    };q.oninput=display;display()
  }})
}
function uvView(){
  const layers=new Map()
  resource?.source.traverse(t=>{
    if(!t.isMesh||!t.geometry)return
    const g=t.geometry
    for(const k of Object.keys(g.attributes).filter(k=>/^uv\d*$/.test(k))){
      if(!layers.has(k))layers.set(k,new Set())
      layers.get(k).add(g)
    }
  })
  if(!layers.size){toast('The displayed model has no UV coordinates.');return}
  const keys=[...layers.keys()].sort()
  dialog({title:'UV layout',body:select('layer','UV set',keys.map(k=>[k,k==='uv'?'UV 0':'UV '+k.slice(2)]),keys[0])+
    '<canvas id="uvCanvas" width="1100" height="1100" aria-label="UV island edges"></canvas><p id="uvInfo" class="muted"></p>',ok:null,cancel:'Close',setup(form){
    const layer=form.querySelector('select'),draw=()=>{
      const c=$('uvCanvas'),ctx=c.getContext('2d'),k=layer.value
      const geometries=layers.get(k),lo=[0,0],hi=[1,1]
      let sum=0,cost=0
      for(const g of geometries){
        const uv=g.attributes[k];sum+=Math.floor((g.index?.count||uv.count)/3)
        for(let i=0;i<uv.count&&cost<1400000;i++,cost++){
          const u=uv.getX(i),v=uv.getY(i)
          if(Number.isFinite(u)&&Number.isFinite(v)){lo[0]=Math.min(lo[0],u);lo[1]=Math.min(lo[1],v);hi[0]=Math.max(hi[0],u);hi[1]=Math.max(hi[1],v)}
        }
      }
      const scale=1040/Math.max(hi[0]-lo[0],hi[1]-lo[1])
      const px=u=>550+(u-(lo[0]+hi[0])/2)*scale,py=v=>550+(v-(lo[1]+hi[1])/2)*scale
      ctx.fillStyle='#1b1b1d';ctx.fillRect(0,0,1100,1100)
      ctx.strokeStyle='#66666b';ctx.lineWidth=2;ctx.strokeRect(px(0),py(1),scale,scale)
      ctx.strokeStyle='#ffae68ad';ctx.lineWidth=1.5;ctx.beginPath()
      let count=0
      for(const g of geometries){
        const uv=g.attributes[k],ix=g.index,limit=ix?.count||uv.count
        for(let i=0;i+2<limit&&count<100000;i+=3,count++){
          for(let j=0;j<3;j++){const n=ix?ix.getX(i+j):i+j;ctx[j?'lineTo':'moveTo'](px(uv.getX(n)),py(1-uv.getY(n)))}
          ctx.closePath()
          if(count%3000===2999){ctx.stroke();ctx.beginPath()}
        }
      }
      ctx.stroke()
      $('uvInfo').textContent=number(count)+' of '+number(sum)+' triangles · '+geometries.size+' geometries · grey border marks the unit tile.'+(count<sum?' View capped for performance.':'')
    }
    layer.onchange=draw;draw()
  }})
}
$('viewModes').onclick=()=>{
  const r=resource,d=last;if(!r||!d)return
  const hasProxy=!!selectPreview(d)
  const original=d.revision.info.playable
  const item=(id,label)=>[label,r.shading===id?'check':'box',()=>shade(id)]
  menu($('viewModes'),[$('viewRole').textContent,item('solid','Shaded'),item('wire','Wireframe'),item('normals','Surface normals'),
    ['Lighting & background…','swatch-book',()=>{stopTurn();editLook(viewer)}],
    [isTurning()?'Stop turntable':'Start turntable','orbit',()=>isTurning()?stopTurn():startTurn(viewer,d,r)],
    ['Save turntable…','download',()=>{stopTurn();recordTurn(viewer,d,r)}],
    !!r.palette&&[r.palette.enabled?'Show saved GLB colours':'Use Blender swatches','swatch-book',()=>togglePalette(r)],
    d.outputs.some(x=>x.role==='render')&&['View Blender still','eye',()=>{last=null;show(d).catch(e=>toast(e.message,[],true))}],
    ['Floor grid',viewer.guide.visible?'check':'grid-2x2',()=>{viewer.guide.visible=!viewer.guide.visible;viewer.render()}],null,
    ['UV layout...','swatch-book',uvView],['Hierarchy and morphs...','layers',inspectHierarchy],
    hasProxy&&original&&[r.display?'Show selected source':'Show display model','external-link',async()=>{
      const wantDisplay=!r.display;await show(d,true,wantDisplay)
      if(wantDisplay)toast('Display model only. The original and outgoing files remain unchanged.')
    }]])
}


// Fill only missing card art. Each queued decode has an immutable revision key.
// The primary viewport never changes selection or camera to make a thumbnail.
const fillQueue=new Map(),attempted=new Set()
let filling=false,fillTimer,cardView
export function requestThumbnail(row,element){
  if(row.thumb||!row.canPreview||row.kind!=='model'||attempted.has(row.current))return
  fillQueue.set(row.current,{id:row.id,rev:row.current,element})
  if(fillQueue.size>70)fillQueue.delete(fillQueue.keys().next().value)
  if(!filling){clearTimeout(fillTimer);fillTimer=setTimeout(nextCard,700)}
}
function cardScene(){
  const renderer=new T.WebGLRenderer({alpha:true,antialias:true,powerPreference:'low-power'})
  renderer.setSize(420,360,false);renderer.outputColorSpace=T.SRGBColorSpace
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.25
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(32,420/360,.001,100)
  const key=new T.DirectionalLight(0xfff1d8,2.6),fill=new T.DirectionalLight(0xe8eeff,1.9)
  key.position.set(3,4,4);fill.position.set(-1,4,-2)
  scene.add(key,fill,new T.HemisphereLight(0xfffafa,0xa5a5ae,1.95))
  const room=new T.Scene();room.background=new T.Color(0xa7a7aa)
  const generator=new T.PMREMGenerator(renderer)
  const environment=generator.fromScene(room,0,.1,25)
  scene.environment=environment.texture;generator.dispose()
  return {renderer,scene,camera,environment}
}
async function nextCard(){
  if(filling||!fillQueue.size)return
  if(resource?.playing||$('modal').open){fillTimer=setTimeout(nextCard,800);return}
  const {element,id,rev}=fillQueue.values().next().value;fillQueue.delete(rev)
  if(!element.isConnected||element.dataset.id!==id||element.querySelector('.thumb img')||last?.revision.id===rev&&resource){
    fillTimer=setTimeout(nextCard,40);return
  }
  filling=true;attempted.add(rev);if(attempted.size>2000)attempted.delete(attempted.values().next().value)
  let object
  try{
    const response=await fetch(media(id,rev,'scene'))
    if(!response.ok||+response.headers.get('Content-Length')>60*1024*1024){await response.body?.cancel();return}
    const bytes=await response.arrayBuffer();if(!element.isConnected)return
    const model=await loader.parseAsync(bytes,'')
    const prepared=prepareScene(model.scene,'card')
    object=prepared.object
    if(prepared.bounds.isEmpty())return
    cardView??=cardScene()
    const {renderer,scene,camera}=cardView
    scene.add(object)
    camera.position.set(.68,.46,1.22).normalize().multiplyScalar(3.54);camera.lookAt(0,0,0)
    renderer.render(scene,camera)
    const png=renderer.domElement.toDataURL('image/png')
    const ok=await call('thumbnail',{id,rev,png})
    if(ok)window.dispatchEvent(new CustomEvent('thumb-ready',{detail:{id,rev}}))
  }catch(e){console.warn('Original retained. Card preview was not generated. '+e.message)}
  finally{if(object)releaseScene(object);cardView?.renderer.renderLists.dispose();filling=false;fillTimer=setTimeout(nextCard,170)}
}


// A temporary still for revision comparison and similarity. No catalogue write.
export async function comparisonStill(d,signal){
  const r=d.revision
  if(!r.info.playable&&!selectPreview(d))throw Error('No scene')
  const response=await fetch(media(d.asset.id,r.id,'scene'),{signal})
  if(!response.ok||Number(response.headers.get('Content-Length'))>60*1024**2){await response.body?.cancel();throw Error('No bounded comparison preview')}
  const model=await loader.parseAsync(await response.arrayBuffer(),'')
  const {object,bounds}=prepareScene(model.scene,'card')
  try{
    signal?.throwIfAborted()
    if(bounds.isEmpty())throw Error('No visible geometry')
    cardView??=cardScene()
    const {scene,camera,renderer}=cardView
    scene.add(object);camera.position.set(.68,.46,1.22).normalize().multiplyScalar(3.75);camera.lookAt(0,0,0)
    renderer.render(scene,camera)
    return renderer.domElement.toDataURL('image/webp',.91)
  }finally{releaseScene(object);cardView?.renderer.renderLists.dispose()}
}

