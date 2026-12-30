'use strict';
const assert=require('node:assert/strict'),{test}=require('node:test');
const layout=()=>import('../src/catalogue-layout.js');
test('Card and list geometry retain responsive layout',async()=>{
 const {cardGeometry}=await layout();
 const g=cardGeometry({width:760,gap:9,list:false,cardWidth:164,windowHeight:900,windowWidth:1440});
 assert.equal(g.columns,4);assert.equal(g.w,183.25);assert.equal(g.h,224);assert.equal(g.stride,233);
 const l=cardGeometry({width:760,gap:9,list:true,cardWidth:164,windowHeight:720,windowWidth:960});
 assert.equal(l.columns,1);assert.equal(l.h,65);assert.equal(l.stride,74);
});
test('Million-row projection reaches final card and keeps DOM overscan bounded',async()=>{
 const {scrollProjection,visibleRows}=await layout();
 const p=scrollProjection({total:1000000,columns:4,stride:233,gap:9,pad:24,visible:800});
 assert.equal(p.track,8000000);assert(p.scale>1);
 const end=p.physicalTop(p.extent);assert.equal(p.logicalTop(end),p.extent);
 const rows=visibleRows({top:p.logicalTop(end),visible:800,stride:233,columns:4,total:1000000});
 assert.equal(rows.last,1000000);assert(rows.last-rows.first<64);
 for(const y of [10000,1234567,p.extent-10000])assert(Math.abs(p.logicalTop(p.physicalTop(y))-y)<=1);
});
test('Empty and ordinary catalogues never need scroll compression',async()=>{
 const {scrollProjection,visibleRows}=await layout();
 for(const total of [0,1,42]){const p=scrollProjection({total,columns:4,stride:233,gap:9,pad:24,visible:800});assert.equal(p.scale,1);assert.equal(p.physicalTop(-1),0);assert.equal(p.logicalTop(0),0);assert(visibleRows({top:0,visible:800,stride:233,columns:4,total}).last<=total)}
});