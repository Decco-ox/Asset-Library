'use strict';
const {app,BrowserWindow,dialog,shell,protocol,ipcMain,utilityProcess,nativeImage,nativeTheme,session,screen}=require('electron');
const {spawn}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {fs,path,id,check,key,resolveChecked,mkdir,at,inside,writeNew,logical,hash,stamp}=require('./core/files.cjs');
const {cleanName,publishTree,verify}=require('./core/files.cjs');
const {mountInfo}=require('./core/catalog.cjs');
const {restore}=require('./core/maintenance.cjs');
const {readable}=require('./core/converter.cjs');
const {webImages}=require('./core/resolver.cjs');
const dev=!app.isPackaged;
const home=dev?path.resolve(process.env.AL2_HOME||path.join(__dirname,'../workbench/dev')):path.dirname(path.dirname(process.execPath));
const profile=mkdir(path.join(home,'Settings')),prefs=path.join(profile,'library-location.json');
const runtime=dev?path.resolve(__dirname,'../workbench/Blender'):path.join(home,'Blender');
const blender=path.join(runtime,'blender.exe');
const icon=path.join(__dirname,'icon.ico');
const title='Asset Library 2';
const uri='app://library/index.html';
const test=dev&&process.env.AL2_TEST==='1';
const legacyRoots=require('./core/files.cjs').legacyLocations(home);
const restricted=[home,path.dirname(process.execPath),...legacyRoots];
let win,service,info,serviceStartup,root,closing=false,ready=false,busy=0;
const pending=new Map(),tokens=new Map();
const log=(...args)=>{if(dev)console.log(...args)};
app.setName(title);app.setPath('userData',profile);app.setPath('sessionData',mkdir(path.join(profile,'Session')));
app.setAppUserModelId('local.assetlibrary.desktop2.harthouse');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
if(!app.requestSingleInstanceLock()){app.quit();return}
app.on('second-instance',()=>{if(win?.isMinimized())win.restore();win?.show();win?.focus()});
protocol.registerSchemesAsPrivileged(['app','library-media'].map(scheme=>({scheme,privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,corsEnabled:true}})));
function bounded(o){
  check(o && Object.getPrototypeOf(o)===Object.prototype && JSON.stringify(o).length<2600000,'Invalid or oversized request');return o;
}
const result=(ok,value)=>ok?{ok,value}:{ok,message:String(value?.message||value).slice(0,2000)};
function token(item){
  for(const [k,v] of tokens)if(v.expiry<Date.now())tokens.delete(k);
  const k=id();tokens.set(k,{...item,expiry:Date.now()+15*60000});return k;
}
function getToken(k){
  const r=tokens.get(key(k));check(r&&r.expiry>Date.now(),'This action has expired. Prepare it again.');
  return r;
}
function invoke(op,q={}){
  return new Promise((resolve,reject)=>{
    check(service,'Library service is offline. Restart to reconnect.');
    const rid=id();pending.set(rid,{resolve,reject,op});
    try{service.postMessage({rid,op,q})}catch(e){pending.delete(rid);reject(e)}
  });
}
function boot(root,expected,create=false){
  return new Promise((resolve,reject)=>{
    const worker=utilityProcess.fork(path.resolve(__dirname,'core/service.cjs'),[],{serviceName:'Asset Library storage',stdio:'pipe'});
    service=worker;
    worker.stderr.on('data',b=>log('Storage:',b.toString().trim()));
    worker.stdout.on('data',b=>log('Storage:',b.toString().trim()));
    worker.on('message',m=>{
      if(m.event){if(win&&!win.isDestroyed())win.webContents.send('library:progress',m.event);return}
      const task=pending.get(m.rid);if(!task)return;
      pending.delete(m.rid);if(m.error)task.reject(Error(m.error));else task.resolve(m.result);
    });
    worker.on('exit',code=>{
      if(worker!==service)return;
      const e=Error('Library service ended ('+code+'). Reopen the app to verify pending changes.');
      service=null;for(const p of pending.values())p.reject(e);pending.clear();
      reject(e);if(!closing&&win&&!win.isDestroyed())win.webContents.send('library:notice',e.message);
    });
    worker.once('spawn',async()=>{
      try{resolve(await invoke('init',{root,expected,create,profile,protected:restricted,runtime:fs.existsSync(blender)&&fs.existsSync(path.join(runtime,'.al2-worker-runtime'))?runtime:null}))}
      catch(e){reject(e)}
    });
  });
}
async function pickFolder(title){
  const r=await dialog.showOpenDialog(win,{title,properties:['openDirectory','createDirectory','dontAddToRecent']});
  return r.canceled?null:resolveChecked(r.filePaths[0],'dir');
}
async function chooseFile(title,extensions,multi=false){
  const r=await dialog.showOpenDialog(win,{title,properties:['openFile','dontAddToRecent',...(multi?['multiSelections']:[])],filters:extensions?[{name:title,extensions}]:undefined});
  return r.canceled?[]:r.filePaths.map(t=>resolveChecked(t,'file'));
}
async function ask(message,detail,action='Continue'){
  return (await dialog.showMessageBox(win,{title,type:'question',buttons:[action,'Cancel'],defaultId:1,cancelId:1,message,detail})).response===0;
}
function remember(selected,uuid){
  const tmp=path.join(profile,'next-'+id()+'.json');
  writeNew(tmp,JSON.stringify({path:selected,id:uuid},null,2));fs.renameSync(tmp,prefs);
}
function ordinaryDestination(p){
  for(const forbidden of [root,...restricted])if(forbidden)check(!inside(forbidden,p),'Select a new location outside the application and its libraries.');
  return p;
}
async function recover(){
  const source=await pickFolder('Choose an Asset Library backup containing Backup.json');if(!source)return;
  const parent=await pickFolder('Choose where to create a separate restored library');if(!parent)return;
  const dest=ordinaryDestination(path.join(parent,'Restored Library '+id().slice(0,8)));
  const value=await restore(source,dest);
  return {...value,token:token({dir:dest})};
}
async function selectLibrary(create=false){
  const folder=await pickFolder(create?'Choose where to create a new library':'Choose an existing Asset Library 2 folder');
  if(!folder)return;
  const dest=create?ordinaryDestination(path.join(folder,'Library '+id().slice(0,8))):folder;
  if(!create){
    check(!legacyRoots.some(dir=>inside(dir,dest)),'Open a version 2 library. The old library stays unchanged.');
    mountInfo(dest);
  }
  if(!await ask(create?'Create a separate empty library?':'Reopen with this library?',dest+'\nThe previous library will be kept.','Open library'))return;
  if(create)require('./core/library.cjs').Library.init(dest);
  remember(dest,mountInfo(dest).id);
  app.relaunch();app.quit();return true;
}
async function connect(){
  let expected;
  root=path.join(home,'Library');
  if(fs.existsSync(prefs)){
    const conf=JSON.parse(fs.readFileSync(resolveChecked(prefs,'file'),'utf8'));
    root=conf.path;expected=conf.id;
  }
  check(!legacyRoots.some(dir=>inside(dir,root)),'Cannot use the version 1 installation as a writable library');
  const result=await boot(root,expected);
  if(!expected)remember(root,result.uuid);
  return result;
}
const editorDir=mkdir(path.join(profile,'Editors'));
function checkLease(work){
  const lease=at(editorDir,key(work)+'.json');
  if(fs.existsSync(lease)){
    const row=JSON.parse(fs.readFileSync(resolveChecked(lease,'file'),'utf8'));
    check(Number.isInteger(row.pid)&&row.pid>0&&row.work===work,'Invalid checkout lease');
    try{process.kill(row.pid,0)}catch(e){if(e.code==='ESRCH'){fs.unlinkSync(lease);return}throw e}
    throw Error('This working copy is open in Blender. Save and close that session before continuing.');
  }
}
function launch(args,work){
  check(fs.existsSync(blender),'Blender is unavailable. Use Export original.');
  const cfg=mkdir(path.join(profile,'Blender'));
  const child=spawn(blender,['--factory-startup','--disable-autoexec',...args],{cwd:runtime,stdio:'ignore',detached:true,env:{...process.env,BLENDER_USER_CONFIG:cfg,BLENDER_USER_SCRIPTS:path.join(cfg,'scripts'),BLENDER_USER_EXTENSIONS:path.join(cfg,'extensions'),PYTHONDONTWRITEBYTECODE:'1'}});
  return new Promise((ok,fail)=>{child.once('spawn',()=>{
    child.unref();
    try{
      if(work){
        const lease=at(editorDir,key(work)+'.json');writeNew(lease,JSON.stringify({pid:child.pid,work}));
        child.once('exit',()=>{try{const row=JSON.parse(fs.readFileSync(resolveChecked(lease,'file'),'utf8'));if(row.pid===child.pid&&row.work===work)fs.unlinkSync(lease)}catch{}});
      }
      ok(true);
    }catch(e){fail(e)}
  });child.once('error',fail)});
}
async function launchSession(file=null,mode='session',work=null){
  if(work)checkLease(work);
  await invoke('publication',{action:'prepare'});
  const args=[];
  if(mode==='native')args.push(resolveChecked(file,'file'));
  args.push('-P',path.join(__dirname,'bridge/blender.py'),'--',root,mode);
  if(file)args.push(resolveChecked(file,'file'));
  await launch(args,work);
}
const select=q=>({id:key(q.id),rev:key(q.rev)});
const ops={
  about:()=>({version:require('./package.json').version,root,blender:fs.existsSync(blender),tool:'Blender 4.5.18 LTS',runtime:process.versions.electron}),
  overview:()=>invoke('overview'),browse:q=>invoke('browse',q),detail:q=>invoke('detail',q),
  edit:q=>invoke('edit',q),organise:q=>invoke('organise',q),cancelReview:q=>invoke('cancelReview',q),
  jobs:()=>invoke('jobs'),jobReport:q=>invoke('jobReport',{id:key(q.id)}),previousDetails:q=>invoke('previousDetails',{id:key(q.id)}),cancel:q=>invoke('cancel',q),accept:q=>invoke('accept',q),thumbnail:q=>invoke('thumbnail',q),
  verify:q=>invoke('verify',q.id?select(q):{}),studio:q=>invoke('studio',q),workEntries:q=>{checkLease(q.work);return invoke('workEntries',q)},capture:q=>{checkLease(q.work);return invoke('capture',q)},
  receipts:()=>invoke('receipts'),
  async drop(q){
    check(Array.isArray(q.paths)&&q.paths.length>0&&q.paths.length<=2000,'Drop files or a folder from Explorer');
    return invoke('review',{paths:q.paths,mode:'files'});
  },
  async pick(q){
    if(q.mode==='folder'||q.mode==='all'){
      const dir=await pickFolder('Select a folder to review');if(!dir)return;
      return invoke('review',{paths:[dir],mode:q.mode});
    }
    if(q.mode==='package'){
      const [src]=await chooseFile('Choose the main asset in your project');if(!src)return;
      const dir=await pickFolder('Choose the project root containing the asset and related files');if(!dir)return;
      check(inside(dir,src),'Choose a parent folder containing the entry file.');
      return invoke('review',{paths:[src],root:dir,whole:true});
    }
    const paths=await chooseFile('Select assets to import',null,true);
    if(paths.length)return invoke('review',{paths});
  },
  async export(q){
    const dest=await pickFolder('Export the selected revision to a new folder');if(!dest)return;
    const r=await invoke('export',{...select(q),dest:ordinaryDestination(dest),acceptIncomplete:q.acceptIncomplete===true});
    return {message:r.message,token:token({file:r.file}),dir:r.dir};
  },
  async open(q){
    const address=select(q),d=await invoke('detail',address),r=d.revision;
    const host=readable.has(r.ext)&&fs.existsSync(blender);
    if(!q.reveal&&host){
      const detail='Only open files from a trusted source. Scripts are disabled. The stored version will stay unchanged.'+
        (r.state==='incomplete'?'\nSome dependencies are missing.':'')+(r.info.newer?'\nThis file was saved in a newer Blender. Avoid resaving in this build.':'');
      if(!await ask('Open '+d.asset.name+' · revision '+r.seq+' in Blender?',detail,'Open copy'))return;
    }
    const w=await invoke('checkout',{...address,role:q.edit?'edit':'copy'});
    if(q.reveal)shell.showItemInFolder(w.file);
    else if(host)await launchSession(w.file,r.ext==='blend'?'native':'exchange',w.work);
    else if(webImages.has(r.ext)){const msg=await shell.openPath(w.file);if(msg)throw Error(msg)}
    else shell.showItemInFolder(w.file);
    return {message:w.resumed?'Existing working copy reopened.':'Working copy created. Stored files are unchanged.',token:token({file:w.file}),work:w.work};
  },
  async work(q){
    const file=await invoke('revealWork',{...select(q),work:key(q.work)});shell.showItemInFolder(file);return true;
  },
  async reveal(q){
    const t=getToken(q.token);
    if(t.file)shell.showItemInFolder(resolveChecked(t.file,'file'));else if(t.dir)await shell.openPath(resolveChecked(t.dir,'dir'));return true;
  },
  publication:q=>{check(['list','review','accept'].includes(q.action));return invoke('publication',q)},
  async relink(q){
    const action=q.action;
    if(action==='start')return invoke('relink',{...select(q),action});
    const ticket=key(q.ticket);
    if(action==='cancel')return invoke('relink',{action,ticket});
    if(action==='save')return invoke('relink',{action,ticket,selections:q.selections,allowPartial:q.allowPartial===true});
    check(action==='file'||action==='folder');
    const selected=action==='folder'?await pickFolder('Search a folder for missing dependencies'):(await chooseFile('Choose the replacement file'))[0];
    if(selected)return invoke('relink',{action,ticket,selected,index:q.index});
  },
  async recovery(q){
    if(q.action==='configure'){
      if(q.enabled===false)return invoke('recovery',{action:'configure',enabled:false});
      const folder=await pickFolder('Choose where to keep recovery points. A separate drive is recommended.');
      if(!folder)return;
      return invoke('recovery',{action:'configure',enabled:true,folder:ordinaryDestination(folder),period:q.period});
    }
    return invoke('recovery',{action:q.action==='run'?'run':'status'});
  },
  tangents:q=>invoke('tangents',q.list===true?{list:true}:select(q)),visual:q=>invoke('visual',q),storage:()=>invoke('storage'),saveCard:q=>invoke('saveCard',{...select(q),data:q.data,previewHash:q.previewHash}),
  async clearCards(){
    if(await ask('Clear rebuilt card images?','Only the local display cache for this library will be cleared. Saved thumbnails and asset files are kept.','Clear cache'))return invoke('clearCards');
  },
  async backup(){
    const dest=await pickFolder('Create a verified backup in a separate location');if(!dest)return;
    const value=await invoke('backup',{dest:ordinaryDestination(dest)});
    return {...value,token:token({dir:value.dir})};
  },
  restore:recover,selectLibrary:q=>selectLibrary(q.create===true),
  async launchBlender(){await launchSession();return {message:'A dedicated Blender session is opening.'}},
  async handoff(q){
    let project;
    if(q.target==='unreal'){
      [project]=await chooseFile('Select the paired Unreal project',['uproject']);if(!project)return;
    }
    const r=await invoke('handoff',{...q,...select(q),project});
    return {token:token({file:r.file,drag:true,mark:stamp(r.file).mark,marks:r.marks,id:q.id,rev:q.rev,target:q.target}),name:path.basename(r.file),message:r.message,expires:r.expires};
  },
  async plugin(){
    const [project]=await chooseFile('Select a closed Unreal project',['uproject']);if(!project)return;
    if(!await ask('Add Asset Library 2 to this project?',project+'\nAdds a project-local plugin and a pairing file under Saved. No existing files will be replaced. Close the editor before continuing.','Add plugin'))return;
    return invoke('plugin',{project});
  },
  async help(){const e=await shell.openPath(path.join(__dirname,'Guide.txt'));if(e)throw Error(e)}
};

function trusted(event){return win&&!win.isDestroyed()&&event.sender===win.webContents&&event.senderFrame===win.webContents.mainFrame&&event.senderFrame.url===uri}
const passive=new Set(['browse','overview','detail','jobs','about','cancel','selectLibrary','receipts','cancelReview']);
for(const [method,fn] of Object.entries(ops)){
  ipcMain.handle('library:'+method,async(e,q)=>{
    if(!trusted(e))return result(false,'Origin not allowed');
    const long=!passive.has(method);
    if(long)busy++;
    try{
      check(!closing,'Closing');const value=await fn(bounded(q));return result(true,value);
    }catch(err){log(method,err.message);return result(false,err)}
    finally{if(long)busy--}
  });
}
ipcMain.handle('library:movie',async(e,q)=>{
  if(!trusted(e)||closing)return result(false,'Preview export unavailable');
  busy++;
  try{
    check(q?.bytes instanceof Uint8Array&&q.bytes.length>=256&&q.bytes.length<=32*1024**2,'Unexpected recording size.');
    const movie=Buffer.from(q.bytes);
    check(movie.toString('hex',0,4)==='1a45dfa3'&&movie.subarray(0,128).includes(Buffer.from('webm')),'Expected a WebM recording.');
    const d=await invoke('detail',select(q));
    const parent=await pickFolder('Save a new turntable folder');if(!parent)return result(true,null);
    const name=cleanName(d.asset.name)+' - r'+d.revision.seq+' - turntable '+id().slice(0,6);
    const data={hash:hash(movie),bytes:movie.length};
    const placed=await publishTree(ordinaryDestination(parent),name,async tmp=>{
      const file=at(tmp,'Turntable.webm');writeNew(file,movie);await verify(file,data);
      writeNew(at(tmp,'Preview.json'),JSON.stringify({...data,revision:d.revision.id,sourceSeal:d.revision.seal,role:'Viewer turntable · display only'},null,2));return {};
    });
    const file=at(placed.dir,'Turntable.webm');await verify(file,data);
    return result(true,{token:token({file})});
  }catch(err){return result(false,err)}finally{busy--}
});
ipcMain.on('library:drag',(e,k)=>{
  if(!trusted(e))return;
  try{
    const t=getToken(k);check(t.drag&&resolveChecked(t.file,'file')&&stamp(t.file).mark===t.mark,'Prepared transfer changed. Prepare another copy.');
    if(t.target==='unreal-drag'){
      check(t.marks?.length&&t.marks.every(m=>inside(path.join(root,'Transfers'),m.file)&&resolveChecked(m.file,'file')&&stamp(m.file).mark===m.mark),'A prepared Unreal file changed. Prepare a fresh copy.');
      tokens.delete(k);
    }
    e.sender.startDrag({file:t.file,icon:nativeImage.createFromPath(path.join(__dirname,'icon.png')).resize({width:54})});
  }catch(ex){e.sender.send('library:notice',ex.message)}
});
function protocols(){
  const ses=session.defaultSession;
  ses.setPermissionRequestHandler((wc,perm,respond)=>respond(false));
  ses.setPermissionCheckHandler(()=>false);
  ses.on('will-download',e=>e.preventDefault());
  ses.webRequest.onBeforeRequest((d,respond)=>{respond({cancel:! /^(?:app:\/\/library\/|library-media:\/\/local\/|blob:|data:|devtools:)/.test(d.url)})});
  protocol.handle('app',async req=>{
    try{
      const u=new URL(req.url),rel=logical(decodeURIComponent(u.pathname.slice(1)));
      check(u.host==='library' && req.method==='GET');
      check(/^(?:index\.html|style\.css|icon\.png|[a-z-]+\.js|three\/[a-zA-Z0-9_./-]+\.js)$/.test(rel));
      const data=await fs.promises.readFile(at(__dirname,rel));
      const type=rel.endsWith('.html')?'text/html':rel.endsWith('.css')?'text/css':rel.endsWith('.png')?'image/png':'text/javascript';
      return new Response(data,{headers:{'Content-Type':type+'; charset=utf-8','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src library-media: blob: data:; img-src 'self' library-media: blob: data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
    }catch{return new Response('Not found',{status:404})}
  });
  protocol.handle('library-media',async req=>{
    try{
      const u=new URL(req.url),bits=u.pathname.split('/');
      check(u.host==='local'&&bits.length===4&&req.method==='GET');
      const m=await invoke('media',{id:key(bits[1]),rev:key(bits[2]),role:key(bits[3])});
      const type=({png:'image/png',glb:'model/gltf-binary',gltf:'model/gltf+json',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',bmp:'image/bmp'})[m.type];
      if(type==='image/webp'&&m.cached&&m.length<=135000){
        const data=Buffer.from(m.cached);check(data.length===m.length&&hash(data)===m.hash);
        return new Response(data,{headers:{'Content-Type':type,'Content-Length':String(data.length),'Access-Control-Allow-Origin':'app://library','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
      }
      check(type&&inside(path.join(root,'Objects'),m.file),'Unknown media');
      const stream=fs.createReadStream(m.file);
      req.signal?.addEventListener('abort',()=>stream.destroy(),{once:true});
      return new Response(require('node:stream').Readable.toWeb(stream),{headers:{'Content-Type':type,'Content-Length':String(m.length),'Access-Control-Allow-Origin':'app://library','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }catch(ex){log('Media',ex.message);return new Response('Unavailable',{status:404,headers:{'Access-Control-Allow-Origin':'app://library'}})}
  });
}
const started=app.whenReady().then(async()=>{
  nativeTheme.themeSource='dark';protocols();
  const size=screen.getPrimaryDisplay().workAreaSize;
  win=new BrowserWindow({width:Math.min(1580,size.width),height:Math.min(980,size.height),minWidth:Math.min(800,size.width),minHeight:Math.min(570,size.height),show:false,title,icon,backgroundColor:'#202022',
    titleBarStyle:'hidden',titleBarOverlay:{color:'#202022',symbolColor:'#ececee',height:35},autoHideMenuBar:true,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,webviewTag:false,devTools:dev,backgroundThrottling:!test}});
  win.removeMenu();
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.on('will-attach-webview',e=>e.preventDefault());
  win.webContents.on('render-process-gone',(_,d)=>{if(!closing)dialog.showErrorBox(title,'The display process stopped ('+d.reason+'). Reopen to resume. Stored files are unchanged.')});
  if(dev)win.webContents.on('console-message',details=>{if(details.level==='error'||details.level==='warning')log('Renderer',details.message?.slice(0,400))});
  win.on('close',e=>{
    if(closing||!service)return;
    if(busy||[...pending.values()].some(t=>['studio','accept','backup','checkout','export','verify','handoff'].includes(t.op))){
      e.preventDefault();win.webContents.send('library:notice','An operation is running. Wait for it to finish or cancel it in Activity.');return;
    }
    e.preventDefault();closing=true;
    invoke('close').then(()=>{service?.kill();win.destroy();app.quit()}).catch(err=>{closing=false;win.webContents.send('library:notice',err.message)});
  });
  try{info=await connect();ready=true}
  catch(e){
    log('Startup',e.message);if(test)throw e;
    if(service){const old=service;service=null;old.kill()}
    const firstUse=!fs.existsSync(prefs)&&!fs.existsSync(root)&&root===path.join(home,'Library');
    const answer=await dialog.showMessageBox(win,firstUse?{type:'question',title,message:'Choose your Asset Library',detail:'Select a version 2 library or restore a backup. You can also start with an empty library beside the application. Existing files stay separate.',buttons:['Choose existing','Restore backup','Create local library','Exit'],defaultId:0,cancelId:3}:{type:'warning',title,message:'Library unavailable',detail:e.message+'\nNo replacement catalogue has been created.',buttons:['Choose existing','Restore backup','Create separate library','Exit'],defaultId:0,cancelId:3});
    try{
      if(firstUse&&answer.response===2){require('./core/library.cjs').Library.init(root);remember(root,mountInfo(root).id);app.relaunch()}
      else if(answer.response===0||answer.response===2)await selectLibrary(answer.response===2);
      if(answer.response===1){const r=await recover();if(r){remember(r.dir,r.uuid);app.relaunch()}}
    }catch(ex){dialog.showErrorBox('Could not open library',ex.message)}
    app.quit();return;
  }
  await win.loadURL(uri);
  if(!test)win.show();
  return {win,invoke,home,root,info};
});
started.catch(e=>{log(e.stack);if(!test)dialog.showErrorBox(title,e.message);app.exit(1)});
app.on('window-all-closed',()=>app.quit());
app.on('will-quit',()=>{closing=true;service?.kill()});
if(test)module.exports=started;

