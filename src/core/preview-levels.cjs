'use strict';
// LODs are separate, optional display outputs bound to the exact Full bytes.
const {check}=require('./files.cjs');
const roles=new Set(['lod-basic','lod-standard']);
function currentFull(detail){
  const r=detail.revision;
  if(r.ext==='glb'&&r.info.playable)return detail.members.find(m=>m.role==='entry');
  if(r.ext==='gltf'&&r.info.playable)return null; // direct JSON sources need a separate qualified path
  const current=role=>detail.outputs.find(m=>m.role===role)||detail.members.find(m=>m.role===role);
  return current('display')||current('preview');
}
function currentLevel(detail,role){
  if(!roles.has(role))return null;
  const full=currentFull(detail);
  if(!full||full.problem)return null;
  return detail.outputs.find(m=>m.role===role&&!m.problem&&m.report?.fullHash===full.hash&&m.report?.sourceSeal===detail.revision.seal)||null;
}
function checkStaticInput(info,validation){
  check(info.playable&&!info.invalid&&validation?.errors===0&&!validation.skipped,'Full preview failed validation or could not be verified');
  check(!info.skins&&!info.bones&&!info.morphs&&!info.actions?.length,'LOD generation is limited to static previews; animated assets retain Full');
  check(Number.isSafeInteger(info.triangles)&&info.triangles>=500,'This preview is already small or has an invalid triangle count');
  check(info.triangles<=2000000&&info.vertices<=3000000&&info.nodes<=20000&&info.images<=128,'This preview exceeds the detail generation resource budget; retain Full');
}
function checkOutputValidation(before,after){
  check(after?.errors===0&&!after.skipped,'Generated preview did not pass glTF validation');
  const warnings=report=>{const counts=new Map();for(const row of report.messages||[])if(row.level===1)counts.set(row.code,(counts.get(row.code)||0)+1);return counts};
  const previous=warnings(before),next=warnings(after);
  check(Number.isSafeInteger(after.warnings)&&after.warnings<=before.warnings&&
    [...next].every(([code,count])=>count<=(previous.get(code)||0))&&
    [...next.values()].reduce((a,b)=>a+b,0)===after.warnings,'Generated preview introduced or could not verify validation warnings');
}
module.exports={currentFull,currentLevel,checkStaticInput,checkOutputValidation};
