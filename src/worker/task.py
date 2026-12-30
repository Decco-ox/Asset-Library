"""Run inside the managed Windows low-privilege worker, never on the vault itself."""
from pathlib import Path
import bpy, json, os, sys, hashlib, math, collections, array, traceback, time
from mathutils import Vector
sys.dont_write_bytecode=True
BASE=Path(__file__).resolve().parent
OUT=BASE.parent/'output'
job=json.loads((BASE/'request.json').read_text(encoding='utf8'))
mode=job['mode']
ops=bpy.ops
ctx=bpy.context
sys.path.insert(0,str(BASE))
import studio
def safe(rel):
    p=(BASE/'package'/rel).resolve()
    if not p.is_relative_to(BASE/'package') or not p.is_file(): raise ValueError('Input missing from working package')
    return p
def finished(value):
    if 'FINISHED' not in value:raise RuntimeError('Blender did not complete the requested operation')
def load(path):
    ops.wm.read_factory_settings(use_empty=True)
    ctx.preferences.filepaths.temporary_directory=str(OUT/'tmp')
    if path is None:return
    ext=path.suffix.lower()
    if ext=='.blend':
        finished(ops.wm.open_mainfile(filepath=str(path),load_ui=False,use_scripts=False))
    else:
        funcs={'.obj':ops.wm.obj_import,'.fbx':ops.import_scene.fbx,'.glb':ops.import_scene.gltf,
               '.gltf':ops.import_scene.gltf,'.stl':ops.wm.stl_import,'.ply':ops.wm.ply_import,
               '.abc':ops.wm.alembic_import,'.bvh':ops.import_anim.bvh,'.dae':ops.wm.collada_import}
        if ext.startswith('.usd'):funcs[ext]=ops.wm.usd_import
        if ext not in funcs:raise ValueError('No tested reader for this format')
        extra={'use_image_search':False} if ext=='.fbx' else {}
        finished(funcs[ext](filepath=str(path),**extra))
    if ctx.object and ctx.object.mode!='OBJECT':ops.object.mode_set(mode='OBJECT')
    ctx.scene.frame_set(ctx.scene.frame_start);ctx.view_layer.update()
def rounded(it):return [round(float(x),7) for x in it]
def matrix(m):return [rounded(t) for t in m]
def stable(data):return hashlib.sha256(json.dumps(data,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()
def named(seq):return sorted(o.name for o in seq if o)
def component(items,field,kind,n):
    if len(items)==0:return None
    a=array.array(kind,[0])*(len(items)*n)
    items.foreach_get(field,a)
    return hashlib.sha256(a.tobytes()).hexdigest()
def graph(material):
    if not material.node_tree:return []
    n=material.node_tree
    items=[]
    for node in n.nodes:
        parts=[]
        for socket in node.inputs:
            val=getattr(socket,'default_value',None)
            if val is not None:
                if isinstance(val,(int,float,str,bool)):parts.append([socket.identifier,val])
                elif hasattr(val,'__len__'):
                    try:parts.append([socket.identifier,rounded(val)])
                    except Exception:pass
        items.append([node.name,node.type,getattr(getattr(node,'image',None),'name',None),parts])
    return [items,sorted((l.from_node.name,l.from_socket.identifier,l.to_node.name,l.to_socket.identifier) for l in n.links)]
def inspect_scene(precise=True):
    scene=ctx.scene
    objects=list(scene.objects)
    meshes=[m for m in objects if m.type=='MESH']
    data=bpy.data
    corners=[o.matrix_world@Vector(b) for o in meshes for b in o.bound_box]
    bounds=None
    if corners:
        lo=[min(c[i] for c in corners) for i in range(3)]
        hi=[max(c[i] for c in corners) for i in range(3)]
        bounds=rounded(hi[i]-lo[i] for i in range(3))
    absent=[]
    for image in data.images:
        if image.source in ('VIEWER','GENERATED') or image.packed_file:continue
        # Images may be lazy-loaded. Check the path rather than the display buffer.
        if not image.filepath:continue
        resolved=bpy.path.abspath(image.filepath,library=image.library)
        paths=[resolved]
        if image.source=='TILED':
            paths=[resolved.replace('<UDIM>',str(t.number)).replace('<UVTILE>','u%d_v%d'%((t.number-1001)%10+1,(t.number-1001)//10+1)) for t in image.tiles]
        for item in paths:
            try:
                if not Path(item).is_file():absent.append(image.name);break
            except OSError:
                absent.append(image.name);break
    for lib in data.libraries:
        if getattr(lib,'is_missing',False):absent.append(lib.name)
    used_materials={s.material for o in meshes for s in o.material_slots if s.material}
    mapped_images={n.image for m in used_materials if m.node_tree for n in m.node_tree.nodes if getattr(n,'image',None)}
    metrics={
        'slots':sum(1 for o in meshes for s in o.material_slots if s.material),'activeMaterials':len(used_materials),
        'imageRefs':len(mapped_images),'uvCoverage':[sum(len(o.data.uv_layers)>i for o in meshes) for i in range(8)],
        'skinMeshes':sum(bool(o.vertex_groups) and any(m.type=='ARMATURE' for m in o.modifiers) for o in meshes),
        'basis':'Blender scene, raw meshes with instances counted per object',
        'objects':len(objects),'meshes':len(meshes),'parents':sum(o.parent is not None for o in objects),
        'vertices':sum(len(o.data.vertices) for o in meshes),'triangles':sum(sum(max(0,len(t.vertices)-2) for t in o.data.polygons) for o in meshes),
        'materials':len(data.materials),'images':len(data.images),'collections':len(data.collections),
        'bones':sum(len(o.bones) for o in data.armatures),'rigs':len(data.armatures),'modifiers':sum(len(o.modifiers) for o in objects),
        'shapeKeys':sum(len(k.key_blocks) for k in data.shape_keys),'actions':named(data.actions),
        'drivers':sum(len(o.animation_data.drivers) for o in objects if o.animation_data),
        'uvSets':max([len(o.data.uv_layers) for o in meshes]or[0]),'bounds':bounds,
        'units':scene.unit_settings.system,'scale':scene.unit_settings.scale_length,'start':scene.frame_start,'end':scene.frame_end,
        'fps':round(scene.render.fps/scene.render.fps_base,5),'unavailable':absent,
        'frames':scene.frame_end-scene.frame_start+1,'collectionNames':named(data.collections)[:1000],
        'meshNames':named(meshes)[:2500],
        'materialList':[{'name':m.name,'colour':rounded(m.diffuse_color),'nodes':len(m.node_tree.nodes) if m.node_tree else 0,'slots':m.users} for m in list(data.materials)[:1000]]
    }
    if not precise:return metrics
    source={}
    for o in sorted(objects,key=lambda t:t.name):
        source[o.name]=dict(kind=o.type,parent=o.parent.name if o.parent else None,data=o.data.name if o.data else None,
                             collections=named(o.users_collection),transform=matrix(o.matrix_world),hidden=[o.hide_viewport,o.hide_render],
                             mods=[(m.name,m.type,m.show_render,m.show_viewport) for m in o.modifiers],
                             constraints=[(m.name,m.type,m.mute) for m in o.constraints],
                             materials=[m.material.name if m.material else None for m in o.material_slots])
    metrics['fingerprints']={'hierarchy':stable(source),'materials':stable({m.name:graph(m) for m in data.materials}),
        'bones':stable({r.name:[(b.name,b.parent.name if b.parent else '',matrix(b.matrix_local),b.use_deform) for b in r.bones] for r in data.armatures}),
        'curves':stable({a.name:[(f.data_path,f.array_index,[(rounded(k.co),k.interpolation,rounded(k.handle_left),rounded(k.handle_right)) for k in f.keyframe_points]) for f in a.fcurves] for a in data.actions}),
        'images':stable({im.name:[im.colorspace_settings.name,im.alpha_mode,[hashlib.sha256(i.packed_file.data).hexdigest() for i in im.packed_files if i.packed_file]] for im in data.images})}
    geo={};uv={};skin={};shape={}
    for m in data.meshes:
        geo[m.name]=[component(m.vertices,'co','f',3),component(m.edges,'vertices','i',2),component(m.loops,'vertex_index','i',1),component(m.polygons,'loop_start','i',1),component(m.polygons,'material_index','i',1)]
        uv[m.name]=[(layer.name,component(layer.uv,'vector','f',2)) for layer in m.uv_layers]
        if m.shape_keys:shape[m.name]=[(k.name,component(k.data,'co','f',3)) for k in m.shape_keys.key_blocks]
        if any(o.type=='MESH' and o.data==m and o.vertex_groups for o in objects):
            h=hashlib.sha256()
            for v in m.vertices:
                if v.groups:h.update(str((v.index,[(g.group,round(g.weight,7)) for g in v.groups])).encode())
            skin[m.name]=h.hexdigest()
    metrics['fingerprints'].update(geometry=stable(geo),uv=stable(uv),skin=stable(skin),shape=stable(shape))
    sample={}
    for frame in sorted(set([scene.frame_start,(scene.frame_start+scene.frame_end)//2,scene.frame_end])):
        scene.frame_set(frame)
        deps=ctx.evaluated_depsgraph_get()
        sample[str(frame)]=stable([(o.name,matrix(e.matrix_world),len(e.data.vertices),component(e.data.vertices,'co','f',3)) for o in sorted(meshes,key=lambda x:x.name) for e in [o.evaluated_get(deps)] if e.type=='MESH' and e.data])
    scene.frame_set(scene.frame_start)
    metrics['fingerprints']['evaluated']=stable(sample)
    return metrics
def glb(target, preview=False):
    finished(ops.export_scene.gltf(filepath=str(target),export_format='GLB',export_animations=True,export_animation_mode='ACTIONS',
        export_frame_range=False,export_force_sampling=True,export_yup=True,export_apply=False,
        export_all_influences=True,export_morph=True,export_extras=True,export_tangents=True,use_renderable=preview))
def run():
    src=safe(job['entry']) if job.get('entry') else None
    if job.get('texture'):job['texture']=str(safe(job['texture']))
    if mode=='PreviewLevels':
        import preview_lod
        info,levels=preview_lod.generate(src,OUT,job.get('profile','generic'))
        return {'blender':bpy.app.version_string,'writer':list(bpy.app.version_file),'mode':mode,'info':info,'levels':levels}
    load(src)
    result={'blender':bpy.app.version_string,'writer':list(bpy.app.version_file),'mode':mode}
    if mode=='Render':
        import native_render
        result['info']=inspect_scene(False)
        result['still']=native_render.render(job,OUT)
        return result
    if mode in ('Inspect','OpenTest'):
        result['info']=inspect_scene(True)
        return result
    if mode in ('FBX','GLB'):
        result['before']=inspect_scene(True)
    if mode not in ('Preview','FBX','GLB','Master'):
        studio.apply(job);ctx.view_layer.update()
    ctx.scene.frame_set(ctx.scene.frame_start)
    result['info']=inspect_scene(False)
    if mode not in ('Preview','FBX','GLB'):
        ops.file.make_paths_absolute()
        finished(ops.file.pack_all())
        result['before']=inspect_scene(True)
        finished(ops.wm.save_as_mainfile(filepath=str(OUT/'model.blend'),compress=True,relative_remap=True))
    if mode=='FBX':
        finished(ops.export_scene.fbx(filepath=str(OUT/'model.fbx'),add_leaf_bones=False,object_types={'ARMATURE','MESH','EMPTY'},
            path_mode='COPY',embed_textures=True,bake_anim_use_all_actions=False,use_mesh_modifiers=True))
    elif mode=='GLB':glb(OUT/'model.glb')
    if mode not in ('FBX','GLB'):
        try:glb(OUT/'preview.glb',preview=True)
        except Exception as e:
            if mode=='Preview':raise
            result['previewError']=str(e)[:500]
    return result
try:
    output=run()
    (OUT/'result.json').write_text(json.dumps(output,ensure_ascii=False,allow_nan=False),encoding='utf8')
except BaseException as exc:
    (OUT/'error.txt').write_text(str(exc)[:2000],encoding='utf8')
    traceback.print_exc()
    raise

