'use strict';
// Apply the local r180 WebGLBindingStates change to the pinned source or verify the patched copy.
// When a renderer outlives thousands of previews, its program IDs keep increasing. An integer key
// on every geometry's plain object can allocate space for all earlier program IDs. A Map only
// holds current bindings. Keep geometry IDs, shader compilation and vertex arrays unchanged.
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const file=p.join(__dirname,'../src/three/build/three.module.min.js');
const original='e2b5ee6bccd38fd6d8a2428546b83c5f2426d84b152ef82be8055556e3b40eb6';
const sha=text=>crypto.createHash('sha256').update(text).digest('hex');
function transform(input,reverse=false) {
  const region='function On(e,t){const n=e.getParameter(e.MAX_VERTEX_ATTRIBS)';
  const i=input.indexOf(region),j=input.indexOf('function Fn(e,t,n){',i);
  assert(i>0&&j>i&&j-i<8000&&input.lastIndexOf(region)===i,'Three.js module changed. Recheck WebGLBindingStates.');
  let body=input.slice(i,j);
  const substitutions=[
    ['o={},r[t.id]=o);let s=o[n.id];void 0===s&&(s={},o[n.id]=s);',
     'o=new Map,r[t.id]=o);let s=o.get(n.id);void 0===s&&(s={},o.set(n.id,s));',1],
    ['for(const e in t){const n=t[e];for(const e in n)l(n[e].object),delete n[e];delete t[e]}delete r[',
     'for(const n of t.values()){for(const e in n)l(n[e].object),delete n[e]}t.clear();delete r[',2],
    ['if(void 0===n[e.id])continue;const i=n[e.id];for(const e in i)l(i[e].object),delete i[e];delete n[e.id]',
     'const i=n.get(e.id);if(void 0===i)continue;for(const e in i)l(i[e].object),delete i[e];n.delete(e.id)',1]
  ];
  for(const [from,to,count] of substitutions){
    const [a,b]=reverse?[to,from]:[from,to];
    assert.equal(body.split(a).length-1,count,'The binding-state method has changed');
    body=body.replaceAll(a,b);
  }
  return input.slice(0,i)+body+input.slice(j);
}
const code=fs.readFileSync(file,'utf8');
if(process.argv[2]==='--apply'){
  assert.equal(sha(code),original,'Only the pinned unmodified r180 module may be patched');
  const updated=transform(code);assert.equal(transform(updated,true),code);
  fs.writeFileSync(file,updated);console.log('Patched r180:',sha(updated));
}else{
  const restored=transform(code,true);
  assert.equal(sha(restored),original);assert.equal(transform(restored),code);
  console.log('WebGL binding cache change verified. Original module SHA-256:',original);
}

