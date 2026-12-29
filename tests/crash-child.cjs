'use strict';
// Intentionally exits only inside the isolated fixture directory.
const p=require('node:path'),assert=require('node:assert/strict');
const {Library}=require('../src/core/library.cjs');
const [home,phase,job]=process.argv.slice(2);
assert(p.dirname(home)===p.resolve('workbench')&&p.basename(home).startsWith('qa-'));
const lib=new Library(p.join(home,'store'),{fault:key=>{if(key===phase)process.exit(77)}});
lib.ingest(p.join(home,'payload.bin'),{job}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});

