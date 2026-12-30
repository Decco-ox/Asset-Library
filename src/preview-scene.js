// Preview-only scene preparation and lifecycle. Never changes the stored asset.
import * as T from './three/build/three.module.min.js'

/** Dispose each owned resource once, including shared geometry/texture data. */
export function releaseScene(root) {
  if (!root) return
  const geometries = new Set(), skeletons = new Set(), materials = new Set()
  const textures = new Set(), images = new Set()
  root.traverse(node => {
    if (node.geometry) geometries.add(node.geometry)
    if (node.skeleton) skeletons.add(node.skeleton)
    for (const material of [node.material || []].flat()) {
      if (!material || materials.has(material)) continue
      materials.add(material)
      for (const value of Object.values(material)) {
        if (!value?.isTexture) continue
        textures.add(value)
        if (value.source?.data?.close) images.add(value.source.data)
      }
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const skeleton of skeletons) skeleton.dispose()
  for (const texture of textures) texture.dispose()
  for (const image of images) image.close()
  for (const material of materials) material.dispose()
  root.removeFromParent()
}

/** Bounds are measured on the loaded scene before applying a viewer-only transform. */
export function prepareScene(source, target = 'viewport') {
  const object = new T.Group()
  object.add(source)
  let bounds
  try { bounds = new T.Box3().setFromObject(object, true) }
  catch (error) { releaseScene(object); throw error }
  if (bounds.isEmpty()) return {object, bounds}
  const size = bounds.getSize(new T.Vector3())
  let center, factor
  if (target === 'viewport') {
    center = bounds.getCenter(new T.Vector3())
    factor = 2.7 / Math.max(1e-7, size.x, size.y, size.z)
  } else {
    const sphere = bounds.getBoundingSphere(new T.Sphere())
    center = sphere.center
    factor = 1 / Math.max(1e-9, sphere.radius)
  }
  object.scale.setScalar(factor)
  object.position.copy(center).multiplyScalar(-factor)
  object.updateMatrixWorld(true)
  return {object, bounds, size, factor, box: bounds.clone().applyMatrix4(object.matrixWorld)}
}

/** Fit every corner using the existing camera lens and orientation. */
export function fitDistance(box, camera) {
  const {min, max} = box
  const inverse = camera.quaternion.clone().invert()
  const tangent = Math.tan(T.MathUtils.degToRad(camera.fov * 0.5))
  let distance = 0
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) {
        const pt = new T.Vector3(x, y, z).applyQuaternion(inverse)
        distance = Math.max(distance, pt.z + Math.max(Math.abs(pt.x) / camera.aspect, Math.abs(pt.y)) / tangent)
      }
    }
  }
  return distance * 1.12
}

/** Shading is a temporary viewer override, not a conversion or source edit. */
export function setSceneShading(resource, kind) {
  for (const [mesh, material] of resource.originals) mesh.material = material
  resource.originals.clear()
  resource.override?.dispose()
  resource.override = null
  resource.shading = kind
  if (kind === 'solid') return
  resource.override = kind === 'wire'
    ? new T.MeshBasicMaterial({color: 0xffe6c7, wireframe: true, side: T.DoubleSide})
    : new T.MeshNormalMaterial({side: T.DoubleSide})
  resource.source.traverse(node => {
    if (!node.isMesh) return
    resource.originals.set(node, node.material)
    node.material = resource.override
  })
}

/** Describe the representation, without implying native shader fidelity. */
export function previewMaterialDetails(model, sourceExtension) {
  const json = model.parser?.json
  const count = Array.isArray(json?.textures) ? json.textures.length : 0
  const baked = json?.asset?.extras?.assetLibraryPreview?.kind === 'baked-uv-base-colour'
  let description
  if (baked && count) {
    description = 'Baked base-colour maps from Blender. Lighting, bump and arbitrary native shaders may differ from the original.'
  } else if (!count && sourceExtension === 'blend') {
    description = 'This GLB contains no image texture maps. Procedural Blender materials can look different from its saved still. Open the original for full shader fidelity.'
  } else {
    description = count ? count + ' texture maps in this GLB representation.' : 'This representation contains no image texture maps.'
  }
  return {count, baked, description}
}

// Keep the renderer's representation order identical to service.mediaObject:
// outputs take precedence within a role; a custom display beats a preview.
export function selectPreview(detail) {
  if (!detail) return undefined
  const out = detail.outputs || [], members = detail.members || []
  const current = role => out.find(item => item.role === role) || members.find(item => item.role === role)
  return current('display') || current('preview')
}

export function previewIdentity(detail) {
  const proxy = selectPreview(detail)
  return proxy ? [proxy.role, proxy.hash, proxy.id || '', proxy.created || ''].join('/') : ''
}

export function relevantLevels(detail, alternate = false) {
  if (!detail || alternate) return {}
  const r = detail.revision
  const direct = r.ext === 'glb' && r.info.playable
  if (r.ext === 'gltf' && r.info.playable) return {}
  const full = direct ? detail.members.find(m => m.role === 'entry') : selectPreview(detail)
  if (!full || full.problem) return {}
  const result = {}
  for (const level of ['basic', 'standard']) {
    const row = detail.outputs.find(m => m.role === 'lod-' + level && !m.problem && m.report?.fullHash === full.hash && m.report?.sourceSeal === r.seal)
    if (row) result[level] = row
  }
  return result
}

export function levelSignature(detail) {
  const levels = relevantLevels(detail)
  return [levels.basic?.hash || '', levels.standard?.hash || ''].join('/')
}

/** Auto is an explicit opt-in preview choice. It only selects already verified levels. */
export function autoPreviewLevel(detail, alternate = false) {
  const levels = relevantLevels(detail, alternate)
  const info = levels.standard?.report || levels.basic?.report
  if (!info) return 'full'
  const tris = info.fullTriangles || 0, bytes = info.fullBytes || 0
  if (levels.basic && (tris >= 250000 || bytes >= 35 * 1048576)) return 'basic'
  if (levels.standard && (tris >= 100000 || bytes >= 10 * 1048576)) return 'standard'
  return 'full'
}