'use strict';
// All commands use this build's catalogue, input resolver, immutable store and job service.
const {Library}=require('./library.cjs');
const {backup,restore}=require('./maintenance.cjs');
const {fs,path,inside,resolveChecked,check,writeNew,key,clock}=require('./files.cjs');
const help=`Asset Library 2 · local commands
  status [--library DIR]
  search [--query WORDS] [--archived] [--limit 1..300] [--offset N]
  inspect --asset ID [--revision ID]
  import --source FILE [--project DIR] [--include-all] [--folder ID]
  import --source DIR [--all] [--duplicate skip|separate|reuse]
  verify [--asset ID --revision ID]
  export --asset ID --revision ID --destination DIR [--allow-incomplete]
  backup --destination DIR
  restore --source BACKUP --destination NEW_DIR --commit
  new --library NEW_DIR --commit
  rebuild-search --commit
Imports are read-only previews unless --commit is provided. Missing dependencies
require --allow-incomplete. Use --report NEW_FILE for a JSON report. Close the
desktop for writer commands. The current library is used unless --library DIR is supplied.`;
const switches=new Set(['commit','all','archived','include-all','allow-incomplete','dry-run']);
const names=new Set(['library','query','limit','offset','asset','revision','source','project','duplicate','destination','folder','report']);
function parse(argv){
  const args={op:argv[0]};
  for(let i=1;i<argv.length;i++){
    check(argv[i].startsWith('--'),'Use named options');
    const k=argv[i].slice(2);
    check(!Object.hasOwn(args,k)&&(names.has(k)||switches.has(k)),'Unknown or duplicate option '+argv[i]);
    if(switches.has(k))args[k]=true;
    else{check(argv[i+1]&&!argv[i+1].startsWith('--'),'Missing value for '+argv[i]);args[k]=argv[++i]}
  }
  check(!(args.commit&&args['dry-run']),'Choose either --commit or --dry-run');
  check(!args['dry-run']||args.op==='import','--dry-run is available for import');
  return args;
}
async function command(args,cwd,home){
  const location=(k)=>{check(args[k],'Missing --'+k);return path.resolve(cwd,args[k])};
  const configured=path.join(home,'Settings','library-location.json');
  const prefs=!args.library&&fs.existsSync(configured)?JSON.parse(fs.readFileSync(resolveChecked(configured,'file'),'utf8')):null;
  const root=args.library?location('library'):prefs?.path||path.join(home,'Library');
  const prior=require('./files.cjs').legacyLocations(home);
  const avoid=[home,...prior];
  const output=(k,existing=false)=>{
    const dest=location(k);
    for(const base of [...avoid,root])check(!inside(base,dest),'Choose a separate destination outside applications and libraries');
    resolveChecked(existing?dest:path.dirname(dest),'dir');
    if(!existing)check(!fs.existsSync(dest),'A different new destination is required.');
    return dest;
  };
  const report=args.report?output('report'):null;
  check(!prior.some(dir=>inside(dir,root)),'The version 1 library is protected.');
  const run=async()=>{
    if(args.op==='new'){
      check(args.commit&&args.library&&avoid.every(t=>!inside(t,root)),'Use new --library NEW_DIR --commit in a separate location');
      Library.init(root);return {created:root};
    }
    if(args.op==='restore'){
      check(args.commit,'Restore creates a new library. Add --commit.');
      return restore(location('source'),output('destination'));
    }
    const op=args.op;
    check(['status','search','inspect','import','verify','export','backup','rebuild-search'].includes(op),'Unknown command. Use --help.');
    const readOnly=['status','search','inspect'].includes(op)||op==='import'&&!args.commit;
    const lib=new Library(root,{readOnly,expected:prefs?.id,protected:avoid});
    try{
      if(op==='status'){
        const o=lib.overview();
        return {id:o.uuid,generation:o.generation,counts:o.counts,folders:o.folders,types:o.types};
      }
      if(op==='search')return lib.browse({scope:args.archived?'archived':'all',sort:'name',query:args.query||'',offset:Number(args.offset||0),limit:Number(args.limit||90)});
      if(op==='inspect')return lib.detail(key(args.asset),args.revision&&key(args.revision));
      if(op==='verify'){
        check(!!args.asset===!!args.revision,'Provide both IDs or neither.');
        return lib.audit(args.asset,args.revision);
      }
      if(op==='backup')return backup(lib,output('destination',true));
      if(op==='export')return lib.exportPackage(key(args.asset),key(args.revision),output('destination',true),{acceptIncomplete:!!args['allow-incomplete']});
      if(op==='rebuild-search'){
        check(args.commit,'Use --commit to rebuild search');
        return lib.write('rebuild search',{},()=>{
          lib.run("INSERT INTO lookup(lookup) VALUES('rebuild')");
          lib.run("INSERT INTO lookup(lookup,rank) VALUES('integrity-check',1)");
          return {indexed:lib.one('SELECT count(*) n FROM docs').n};
        });
      }
      const duplicate=args.duplicate||'skip';check(['skip','separate','reuse'].includes(duplicate),'Unknown duplicate policy');
      const inputs=await lib.review([location('source')],{mode:args.all?'all':'folder'});
      check(inputs.length<=2000,'Choose up to 2,000 entries per reviewed batch.');
      if(args.folder)lib.folder(args.folder);
      if(args['include-all'])check(inputs.length===1&&args.project,'--include-all needs one entry file and --project');
      const results=[];
      for(const input of inputs){
        const report={name:path.basename(input.file)};
        try{
          const v=await lib.previewPlan(input.file,{root:args.project?location('project'):input.root,whole:!!args['include-all']});
          const {entry,bytes,state,issues,files}=v.plan;
          Object.assign(report,{entry,bytes,state,issues,files:files.map(m=>({rel:m.rel,role:m.role,bytes:m.bytes})),fingerprint:v.fingerprint,duplicates:v.duplicates});
          if(args.commit){
            if(v.duplicates.length&&duplicate==='skip'){report.skipped='Duplicate';continue}
            const value=await lib.ingest(input.file,{folder:args.folder,plan:v.plan,expected:v.fingerprint,duplicate,acceptIncomplete:!!args['allow-incomplete']});
            check(value.id,'Duplicate found during commit. No new asset was added.');
            report.result=value;
          }
        }catch(e){report.error=e.message}
        finally{results.push(report)}
      }
      return {dryRun:!args.commit,items:results,failed:results.filter(r=>r.error).length};
    }finally{await lib.queue;lib.close()}
  };
  let result;
  try{const value=await run();result={schema:1,at:clock(),op:args.op,ok:!value.failed,value}}
  catch(e){result={schema:1,at:clock(),op:args.op,ok:false,error:e.message,details:e.report}}
  if(report)writeNew(report,JSON.stringify(result,null,2));
  return result;
}
module.exports={parse,command};
if(require.main===module){
  const env=process.env;
  const packaged=!!env.AL2_CLI_COUNT;
  const argv=packaged?Array.from({length:Number(env.AL2_CLI_COUNT)},(_,i)=>env['AL2_CLI_'+i]):process.argv.slice(2);
  const cwd=packaged?env.AL2_CLI_CWD:process.cwd(),home=packaged?path.resolve(__dirname,'../../../..'):path.resolve(__dirname,'../../workbench/dev');
  if(!argv.length||['help','--help','-h'].includes(argv[0]))console.log(help);
  else Promise.resolve().then(()=>command(parse(argv),cwd,home)).then(result=>{
    console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=2;
  }).catch(e=>{console.error(JSON.stringify({ok:false,error:e.message}));process.exitCode=1});
}
