// A GLB that omits baseColorFactor is white by definition. A Blender exporter can
// do this for a procedural material. Keep the saved GLB available exactly as read.
// The override uses only matched viewport RGB swatches, never guessed shader colours.
const noBase=def=>def&&def.pbrMetallicRoughness?.baseColorFactor===undefined&&
  def.pbrMetallicRoughness?.baseColorTexture===undefined&&
  !def.extensions?.KHR_materials_pbrSpecularGlossiness&&!def.extensions?.KHR_materials_unlit

export function needsSwatches(revision,proxy,direct){
  return !direct&&revision.ext==='blend'&&proxy?.role==='preview'&&!revision.info.newer&&!revision.info.linked
}

function onlyNamed(items){
  const result=new Map()
  for(const item of items){
    const name=item?.name
    if(typeof name!=='string'||!name||name.includes('\ufffd'))continue
    result.set(name,result.has(name)?null:item)
  }
  return result
}

export function previewSwatches(model,materials){
  const defs=model.parser?.json?.materials,ids=model.parser?.associations
  if(!Array.isArray(materials)||!materials.length||!Array.isArray(defs)||!ids||defs.length>1000)return null
  if(!defs.some(noBase))return null
  const source=onlyNamed(materials),indexed=onlyNamed(defs)
  const matches=new Map(),used=new Set(),skipped=new Set()
  model.scene.traverse(node=>{
    for(const m of [node.material||[]].flat()){
      used.add(m)
      if(!node.isMesh||node.instanceColor||node.geometry?.attributes?.color||m.vertexColors||m.map||!m.isMeshStandardMaterial){
        skipped.add(m);continue
      }
      const i=ids.get(m)?.materials,def=defs[i]
      if(!Number.isInteger(i)||!noBase(def)||indexed.get(def.name)!==def||def.name!==m.name)continue
      const rgba=source.get(def.name)?.viewport
      if(!Array.isArray(rgba)||rgba.length!==4||!rgba.every(x=>Number.isFinite(x)&&x>=0&&x<=1))continue
      if(m.color.r!==1||m.color.g!==1||m.color.b!==1)continue
      if(!matches.has(m))matches.set(m,{name:m.name,saved:m.color.clone(),rgb:rgba.slice(0,3)})
    }
  })
  for(const m of skipped)matches.delete(m)
  const distinct=new Set([...matches.values()].map(({rgb})=>rgb.join(',')))
  if(!distinct.size||distinct.size===1&&distinct.has('1,1,1'))return null
  const names=new Set([...matches.values()].map(v=>v.name))
  const automatic=matches.size===used.size&&distinct.size>1&&defs.every(noBase)&&!model.parser.json.textures?.length
  // Never keep model.parser here. It owns the original byte buffer and resource cache.
  return {source,names,automatic,enabled:false,set(on){
    for(const [m,x] of matches){
      if(on)m.color.setRGB(...x.rgb)
      else m.color.copy(x.saved)
    }
    this.enabled=on
  }}
}

