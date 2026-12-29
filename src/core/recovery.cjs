'use strict';
// One configuration per library at this location. A restored copy never inherits a schedule.
const {fs,path,hash,id,check,resolveChecked,writeNew,outside,inside}=require('./files.cjs');
const {backup}=require('./maintenance.cjs');
const periods=[1,6,12,24,72,168];
const timestamp=ms=>new Date(ms).toISOString();
class Recovery {
  constructor(lib,profile,options={}){
    this.lib=lib;this.now=options.now||Date.now;this.notify=options.notify||(()=>{});
    this.file=path.join(resolveChecked(profile,'dir'),'recovery-'+hash(lib.uuid+'|'+lib.root.toLowerCase()).slice(0,32)+'.json');
    this.state={enabled:false,period:24};this.running=false;
    if(!fs.existsSync(this.file))return;
    try{
      const file=resolveChecked(this.file,'file');check(fs.statSync(file).size<64*1024);
      const state=JSON.parse(fs.readFileSync(file,'utf8'));
      check(state.uuid===lib.uuid&&state.root===lib.root&&typeof state.enabled==='boolean'&&periods.includes(state.period));
      if(state.enabled)check(path.isAbsolute(state.folder)&&Number.isFinite(state.next));
      this.state=state;
    }catch{this.state.error='Schedule settings could not be read. Choose a backup folder again.'}
  }
  save(next){
    const tmp=this.file+'.'+id()+'.tmp';
    const state={...next,uuid:this.lib.uuid,root:this.lib.root};
    resolveChecked(this.file,null,true);writeNew(tmp,JSON.stringify(state,null,2));
    fs.renameSync(tmp,this.file);this.state=state;
  }
  status(){
    const {enabled,period,folder,last,next,error,attempts,history=[]}=this.state;
    return {enabled,period,folder,last,next:enabled&&next?timestamp(next):null,error,running:this.running,attempts,history,
      sameDrive:!!folder&&path.parse(folder).root.toLowerCase()===path.parse(this.lib.root).root.toLowerCase()};
  }
  configure({enabled,period,folder}){
    check(!this.running,'A recovery point is being created. Wait for it to finish.');
    check(typeof enabled==='boolean');
    if(!enabled){this.save({...this.state,enabled:false,error:null});return this.status()}
    check(periods.includes(period),'Choose a supported interval');
    const dest=outside(folder||this.state.folder,this.lib.protected);
    check(!inside(this.lib.root,dest),'Keep backups outside the library');
    const same=this.state.folder===dest;
    this.save({enabled:true,folder:dest,period,next:this.now(),last:same?this.state.last:null,history:same?this.state.history:[],sequence:same?this.state.sequence||0:0});
    return this.status();
  }
  async tick(force=false){
    const s=this.state,l=this.lib;
    if(!s.enabled||this.running||(!force&&this.now()<s.next))return this.status();
    if(l.currentJobs.size||l.readOnly||l.startupPending){
      check(!force,'Finish current operations first.');return this.status();
    }
    this.running=true;this.notify({recovery:this.status()});
    try{
      const dest=outside(s.folder,l.protected);
      const result=await backup(l,dest,(s.sequence||0)%7===0?null:s.last);
      const last={...result,date:timestamp(this.now())};
      this.save({...s,last,sequence:(s.sequence||0)+1,attempts:0,error:null,next:this.now()+s.period*3600000,
        history:[last,...(s.history||[])].slice(0,8)});
    }catch(err){
      const attempts=(s.attempts||0)+1;
      const retry={...s,error:String(err.message||err).slice(0,650),attempts,next:this.now()+Math.min(60,5*Math.pow(2,Math.min(5,attempts-1)))*60000};
      try{this.save(retry)}catch{this.state={...retry,error:retry.error+' Cannot update schedule settings.'}}
    }finally{this.running=false;this.notify({recovery:this.status(),finishedRecovery:true})}
    return this.status();
  }
}
module.exports={Recovery,periods};

