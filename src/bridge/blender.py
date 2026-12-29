"""Asset Library 2, registered only in the session that the library launches."""
from pathlib import Path
import importlib.util
import sys
import bpy
from mathutils import Vector
from bpy_extras import view3d_utils
sys.dont_write_bytecode=True
here=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('al2_envelope',here/'Unreal'/'Content'/'Python'/'al2_envelope.py')
env=importlib.util.module_from_spec(spec)
spec.loader.exec_module(env)
require=env.require
root=None
working=None

def load_exchange(path):
    ext=path.suffix.lower()
    ops=bpy.ops
    handlers={'.obj':ops.wm.obj_import,'.fbx':ops.import_scene.fbx,'.glb':ops.import_scene.gltf,
              '.gltf':ops.import_scene.gltf,'.stl':ops.wm.stl_import,'.ply':ops.wm.ply_import,
              '.abc':ops.wm.alembic_import,'.bvh':ops.import_anim.bvh,'.dae':ops.wm.collada_import}
    if ext in ('.usd','.usda','.usdc','.usdz'):
        handlers[ext]=ops.wm.usd_import
    require(ext in handlers,'Unsupported format. Export the original for a different reader.')
    kwargs={'use_image_search':False} if ext=='.fbx' else {}
    result=handlers[ext](filepath=str(path),**kwargs)
    require('FINISHED' in result,'The importer cancelled. Review its messages.')
    bpy.context.view_layer.update()

def texture(req,path,obj):
    require(obj and obj.type=='MESH' and obj.is_editable,'Select one editable mesh first')
    slot=req['policy']['slot']
    require(0<=slot<max(1,len(obj.material_slots)),'That material slot does not exist')
    uv=req['policy'].get('uv')
    layer=obj.data.uv_layers.get(uv) if uv else obj.data.uv_layers.active
    require(layer,'This mesh needs the requested UV map')
    if not obj.material_slots:
        require(obj.data.users==1 and obj.data.is_editable,'Add a material slot to this shared mesh explicitly first')
    old=obj.material_slots[slot].material if obj.material_slots else None
    image=bpy.data.images.load(str(path),check_existing=False)
    image.colorspace_settings.name=req['policy']['colour']
    # Keep the staged file as the source path and embed the texture in this editor session.
    image.pack()
    mat=bpy.data.materials.new(req['name'])
    mat.use_nodes=True
    nodes=mat.node_tree.nodes
    sample=nodes.new('ShaderNodeTexImage')
    sample.image=image
    sample.location=(-325,300)
    coords=nodes.new('ShaderNodeUVMap')
    coords.uv_map=layer.name
    coords.location=(-525,300)
    shader=next(n for n in nodes if n.type=='BSDF_PRINCIPLED')
    mat.node_tree.links.new(coords.outputs['UV'],sample.inputs['Vector'])
    mat.node_tree.links.new(sample.outputs['Color'],shader.inputs['Base Color'])
    if obj.material_slots:
        target=obj.material_slots[slot]
        target.link='OBJECT'
        target.material=mat
    else:
        obj.data.materials.append(mat)
    return dict(object=obj.name,slot=slot,previous=old.name if old else None,material=mat.name,
                image=image.name,colour=image.colorspace_settings.name,uv=layer.name)

def native(req,path,collection,warnings):
    link=req['operation']=='link'
    selected=req['collection']
    with bpy.data.libraries.load(str(path),link=link,relative=False) as (source,load):
        names=list(source.collections)
        if selected:
            require(selected in names,'No collection with that name in this file')
        if link:
            require(names,'Link needs a named collection. Open the native copy or append instead.')
        load.collections=[selected] if selected else names
        if not selected and not link:
            load.objects=list(source.objects)
    loaded=[x for x in load.collections if x]
    children={child for c in loaded for child in c.children}
    top=[c for c in loaded if c not in children]
    meshes={o for c in top for o in c.all_objects}
    items=[]
    if link:
        for c in top:
            instance=bpy.data.objects.new(c.name,None)
            instance.instance_type='COLLECTION'
            instance.instance_collection=c
            collection.objects.link(instance)
            items.append(instance)
        warnings.append('Linked collections use a pinned read-only revision. Standalone scene objects are outside this scope.')
    else:
        outside=[] if selected else [o for o in load.objects if o and o not in meshes]
        included=lambda o:req['policy']['includeLighting'] or o.type not in ('LIGHT','CAMERA','LIGHT_PROBE')
        omitted=[]
        if not req['policy']['includeLighting']:
            for o in meshes:
                if not included(o):
                    require(not any(child in meshes and included(child) for child in o.children),
                            'A camera or light parents other objects. Include cameras and lights.')
                    omitted.append(o)
            for c in set(loaded+[child for parent in top for child in parent.children_recursive]):
                for o in list(c.objects):
                    if o in omitted:
                        c.objects.unlink(o)
        for c in top:
            collection.children.link(c)
        for o in outside:
            if included(o):collection.objects.link(o)
        items=list(collection.all_objects)
        if omitted or any(not included(o) for o in outside):
            warnings.append('Cameras or lights were omitted by request.')
    warnings.append('This is a collection operation. World, render and timeline settings remain those of the destination scene.')
    return items

def apply(req,path,at=None,obj=None):
    ctx=bpy.context
    require(ctx.mode=='OBJECT','Return to Object Mode and try again')
    require(ctx.scene and ctx.scene.collection.is_editable,'Choose an editable scene')
    common=dict(editor='Blender',version=bpy.app.version_string,project=bpy.data.filepath or 'unsaved scene',
                scene=ctx.scene.name,frame=ctx.scene.frame_current,units=ctx.scene.unit_settings.system,
                scale=ctx.scene.unit_settings.scale_length,warnings=[])
    operation=req['operation']
    if operation=='texture':
        common.update(texture(req,path,obj or ctx.active_object))
        return 'applied',common
    before=set(ctx.scene.objects)
    original_actions=set(bpy.data.actions)
    original_collections=set(bpy.data.collections)
    target=ctx.collection or ctx.scene.collection
    require(target.is_editable,'Choose a local collection')
    if operation in ('link','append'):
        require(path.suffix.lower()=='.blend','Append and link require BLEND')
        outer=bpy.data.collections.new(req['name']+' · r'+str(req['seq']))
        try:
            added=native(req,path,outer,common['warnings'])
            require(added,'The selected collection is empty')
            target.children.link(outer)
        except Exception:
            if not outer.users:
                bpy.data.collections.remove(outer)
            raise
    else:
        load_exchange(path)
        added=list(set(ctx.scene.objects)-before)
        common['warnings'].append('Exchange import uses the bundled Blender importer. Inspect shading, animation and units before saving.')
    ctx.view_layer.update()
    require(added,'The importer produced no scene objects')
    anchor=None
    if req['policy']['placement']:
        members=set(added)
        roots=[o for o in added if o.parent not in members]
        require(all(o.is_editable and o.parent is None for o in roots),'Placement needs editable roots with no external parents')
        anchor=bpy.data.objects.new(req['name']+' · placement',None)
        target.objects.link(anchor)
        for o in roots:o.parent=anchor
        anchor.location=at if at is not None else ctx.scene.cursor.location
        ctx.view_layer.update()
    try:
        bpy.ops.object.select_all(action='DESELECT')
        focus=anchor or next((o for o in added if o.visible_get()),added[0])
        focus.select_set(True)
        ctx.view_layer.objects.active=focus
    except RuntimeError:
        common['warnings'].append('Some imported objects are hidden by the current view layer.')
    meshes=[o for o in added if o.type=='MESH']
    common.update(objects=len(added),meshes=len(meshes),vertices=sum(len(o.data.vertices) for o in meshes),
                  parents=sum(o.parent in added for o in added),bones=sum(len(o.data.bones) for o in added if o.type=='ARMATURE'),
                  actions=sorted(a.name for a in set(bpy.data.actions)-original_actions)[:2000],
                  collections=sorted(c.name for c in set(bpy.data.collections)-original_collections)[:2000],
                  blocks=sorted((o.name,o.type,str(o.session_uid)) for o in added)[:3000],
                  anchor=list(anchor.location) if anchor else None,source=str(path) if operation=='link' else path.name)
    if len(added)>3000:common['warnings'].append('The data-block list is limited to 3,000 entries.')
    return ('linked' if operation=='link' else 'placed' if anchor else 'imported'),common

def consume(path,at=None,obj=None):
    return env.consume(root,path,'blender',lambda req,file:apply(req,file,at,obj))

class AL2_OT_accept(bpy.types.Operator):
    bl_idname='asset_library_2.accept'
    bl_label='Accept Asset Library transfer'
    bl_options={'UNDO'}
    filepath:bpy.props.StringProperty(subtype='FILE_PATH',options={'SKIP_SAVE','HIDDEN'})
    def invoke(self,context,event):
        try:
            self.location=None
            self.hit=None
            if self.filepath:
                req=env.validate(root,self.filepath,'blender')
                if context.region and context.region_data:
                    region,rv=context.region,context.region_data
                    point=(event.mouse_region_x,event.mouse_region_y)
                    origin=view3d_utils.region_2d_to_origin_3d(region,rv,point)
                    direction=view3d_utils.region_2d_to_vector_3d(region,rv,point)
                    hit,loc,_,_,item,_=context.scene.ray_cast(context.evaluated_depsgraph_get(),origin,direction)
                    self.location=loc if hit else view3d_utils.region_2d_to_location_3d(region,rv,point,context.scene.cursor.location)
                    if hit:self.hit=item.original
            else:
                p,req=env.latest(root,'blender')
                self.filepath=str(p)
            self.selection=req
            self.target=self.hit or context.active_object
            return context.window_manager.invoke_props_dialog(self,width=445,confirm_text='Accept transfer')
        except Exception as exc:
            self.report({'ERROR'},str(exc))
            return {'CANCELLED'}
    def draw(self,context):
        q=self.selection
        self.layout.label(text=q['name']+'  |  Revision '+str(q['seq']))
        self.layout.label(text=q['operation'].title()+'  |  '+q['entry'])
        if q['operation']=='texture':
            self.layout.label(text='Target: '+(self.target.name if self.target else 'No mesh selected')+'  |  Slot '+str(q['policy']['slot']))
            self.layout.label(text=(q['policy']['uv'] or 'Active UV')+'  |  '+q['policy']['colour'])
        elif q['operation'] in ('append','link'):
            self.layout.label(text=q['collection'] or 'Top-level collections')
        if q['policy']['placement']:self.layout.label(text='Place at the cursor or drop point')
        self.layout.label(text='Accept only files from a trusted source.',icon='INFO')
    def execute(self,context):
        try:
            status,outcome=consume(self.filepath,getattr(self,'location',None),getattr(self,'target',None))
            self.report({'INFO'},'Asset Library 2 · '+status)
            return {'FINISHED'}
        except Exception as exc:
            self.report({'ERROR'},str(exc))
            return {'CANCELLED'}

class AL2_FH_transfer(bpy.types.FileHandler):
    bl_idname='AL2_FH_transfer'
    bl_label='Asset Library 2'
    bl_import_operator='asset_library_2.accept'
    bl_file_extensions='.alasset'
    @classmethod
    def poll_drop(cls,context):
        return context.area and context.area.type=='VIEW_3D' and context.mode=='OBJECT'

class AL2_OT_save_edit(bpy.types.Operator):
    bl_idname='asset_library_2.save_edit'
    bl_label='Save as library working BLEND'
    def execute(self,context):
        try:
            require(working and not bpy.data.filepath,'Use Save on the current file, or open an exchange copy first.')
            dest=env.checked(working,True)/'Edited.blend'
            require(not dest.exists(),'Edited.blend already exists. Use Save As and choose another name.')
            result=bpy.ops.wm.save_as_mainfile(filepath=str(dest),check_existing=True,relative_remap=True)
            require('FINISHED' in result,'The file was not saved')
            self.report({'INFO'},'Saved Edited.blend. In Asset Library, use History > Capture edits.')
            return {'FINISHED'}
        except Exception as exc:
            self.report({'ERROR'},str(exc))
            return {'CANCELLED'}

def publish_scene(asset_name,project_root='',include_files=True):
    """Stage a whole native scene without changing its active file or the catalogue."""
    import base64,hashlib,hmac,json,os,uuid,datetime
    from pathlib import PureWindowsPath
    folder=env.checked(root,True)
    marker=json.loads(env.small(folder/'library.json',4096))
    require(marker.get('schema')==2 and marker.get('product')=='Asset Library 2','Not a paired library')
    secret=env.secret(folder)
    requests=env.checked(folder/'Bridge'/'Publish',True)
    display=asset_name.strip()
    require(display and len(display)<=160 and all(ord(ch)>=32 for ch in display),'Enter a publication name')
    path_before=bpy.data.filepath
    original=Path(path_before) if path_before else None
    project=env.checked(bpy.path.abspath(project_root),True) if project_root else env.checked(original.parent,True) if original else None
    if project:
        require(project.parent!=project,'Choose a project folder, not an entire drive')
        if original:require(original.is_relative_to(project),'Choose a project root containing this Blender file')
        require(not project.is_relative_to(folder) or project.is_relative_to(folder/'Working'),'Publish only from an editable working folder or external project')
    dirty=[x.name for x in bpy.data.images if x.is_dirty and x.source!='VIEWER' and x.users]
    require(not dirty,'Save or pack edited images before publishing. '+', '.join(dirty[:4]))
    identifier=str(uuid.uuid4())
    work=env.checked(folder/'Working',True)/identifier
    work.mkdir()
    base=env.checked(work,True)
    entry=original.relative_to(project) if original and project else Path('Scene.blend')
    if entry.suffix.lower()!='.blend':entry=entry.with_suffix('.blend')
    target=base/entry
    target.parent.mkdir(parents=True,exist_ok=True)
    env.checked(target.parent,True)
    files=[];warnings=[]
    def warn(message):
        if len(warnings)<128 and message not in warnings:warnings.append(message[:512])
    def register(path):
        file=env.checked(path)
        require(file.is_relative_to(base),'Unexpected publication path')
        before=file.stat()
        with file.open('rb') as stream:digest=hashlib.file_digest(stream,'sha256').hexdigest()
        after=file.stat()
        require((before.st_size,before.st_mtime_ns)==(after.st_size,after.st_mtime_ns),'Published file changed')
        files.append({'rel':file.relative_to(base).as_posix(),'hash':digest,'bytes':after.st_size})
    def copy_dependency(raw):
        if not raw or raw in {'//','.'}:return
        if not raw.startswith('//') or not original:
            warn('An absolute or unsaved link needs review. '+raw);return
        relative=raw[2:]
        if PureWindowsPath(relative).drive or PureWindowsPath(relative).root or ':' in relative:
            warn('External reference skipped. '+raw);return
        src=Path(os.path.abspath(original.parent/relative))
        if not src.is_relative_to(project):
            warn('Outside the selected project. '+raw);return
        if not src.is_file():
            warn('Missing file, tile pattern or cache. '+raw);return
        src=env.checked(src)
        if src.is_relative_to(folder) and not src.is_relative_to(folder/'Working'):
            warn('Internal library path skipped. '+raw);return
        require(not src.is_relative_to(base),'Cannot publish a self-reference')
        dest=base/src.relative_to(project)
        if dest in copied:return
        require(len(copied)<1999,'Use a full reviewed import for larger dependency sets')
        dest.parent.mkdir(parents=True,exist_ok=True);env.checked(dest.parent,True)
        before=src.stat();digest=hashlib.sha256()
        with src.open('rb') as old,dest.open('xb') as new:
            while block:=old.read(1024*1024):
                digest.update(block);new.write(block)
            new.flush();os.fsync(new.fileno())
        after=src.stat()
        require((before.st_size,before.st_mtime_ns)==(after.st_size,after.st_mtime_ns),'A dependency changed while publishing')
        register(dest);copied.add(dest)
        require(files[-1]['hash']==digest.hexdigest(),'The dependency copy differs from its source')
    copied=set()
    if include_files:
        for raw in dict.fromkeys(bpy.utils.blend_paths(absolute=False,packed=False,local=False)):
            copy_dependency(raw)
    else:warn('External dependencies were excluded by the publisher. Check the package before use.')
    require(not target.exists(),'The publication entry conflicts with a dependency')
    result=bpy.ops.wm.save_as_mainfile(filepath=str(target),copy=True,check_existing=True,compress=True,relative_remap=False)
    require('FINISHED' in result and bpy.data.filepath==path_before,'Could not save an independent Blender copy')
    register(target)
    request={'kind':'blender-publication','schema':1,'id':identifier,'library':marker['id'],'entry':entry.as_posix(),
             'name':display,'blender':'Blender '+bpy.app.version_string,'date':datetime.datetime.now(datetime.timezone.utc).isoformat(),
             'files':files,'warnings':warnings}
    data=json.dumps(request,ensure_ascii=False,separators=(',',':')).encode()
    require(len(data)<5*1024**2,'The publication manifest is too large')
    envelope={'body':base64.b64encode(data).decode(),'mac':hmac.new(secret,data,hashlib.sha256).hexdigest()}
    pending=requests/(identifier+'.partial')
    with pending.open('x',encoding='utf8') as stream:
        json.dump(envelope,stream);stream.flush();os.fsync(stream.fileno())
    pending.rename(requests/(identifier+'.alpublish'))
    return request

class AL2_OT_publish(bpy.types.Operator):
    bl_idname='asset_library_2.publish'
    bl_label='Publish to Asset Library 2'
    bl_description='Send an independent native copy of the complete scene to the library inbox'
    asset_name:bpy.props.StringProperty(name='Name',maxlen=160)
    project_root:bpy.props.StringProperty(name='Project folder',subtype='DIR_PATH')
    include_files:bpy.props.BoolProperty(name='Include relative files inside this project',default=True)
    def invoke(self,context,event):
        self.asset_name=Path(bpy.data.filepath).stem if bpy.data.filepath else context.scene.name
        self.project_root=str(Path(bpy.data.filepath).parent) if bpy.data.filepath else ''
        return context.window_manager.invoke_props_dialog(self,width=510)
    def draw(self,context):
        self.layout.label(text='Send the complete scene to the local review inbox.',icon='FILE_BLEND')
        self.layout.prop(self,'asset_name');self.layout.prop(self,'include_files')
        if self.include_files:self.layout.prop(self,'project_root')
        self.layout.label(text='Check linked scenes, caches and textures before accepting.')
        self.layout.label(text='Your active file and the current library version are kept.')
    def execute(self,context):
        try:
            request=publish_scene(self.asset_name,self.project_root,self.include_files)
            self.report({'INFO'},'Staged '+str(len(request['files']))+' files. Review them under Integrations > Blender inbox.')
            return {'FINISHED'}
        except Exception as exc:
            self.report({'ERROR'},str(exc));return {'CANCELLED'}

def menu(self,context):
    self.layout.separator()
    self.layout.operator_context='INVOKE_DEFAULT'
    self.layout.operator(AL2_OT_accept.bl_idname,text='Accept Asset Library 2 transfer',icon='IMPORT')
    self.layout.operator(AL2_OT_publish.bl_idname,icon='EXPORT')
    if working and not bpy.data.filepath:self.layout.operator(AL2_OT_save_edit.bl_idname,icon='FILE_TICK')

def register(folder):
    global root
    root=env.checked(folder,True)
    for cls in (AL2_OT_accept,AL2_FH_transfer,AL2_OT_save_edit,AL2_OT_publish):
        bpy.utils.register_class(cls)
    bpy.types.TOPBAR_MT_file.append(menu)

def start(args):
    global working
    folder=env.checked(args[0],True)
    mode=args[1]
    if mode in ('exchange','native'):
        entry=env.checked(args[2])
        base=env.checked(folder/'Working',True)
        require(entry.is_relative_to(base) and len(entry.relative_to(base).parts)>=2,'Invalid checkout path')
        if mode=='exchange':
            working=entry.parent
            bpy.ops.wm.read_factory_settings(use_empty=True)
            load_exchange(entry)
            if not bpy.app.background:
                for area in bpy.context.screen.areas:
                    if area.type=='VIEW_3D':
                        reg=next(r for r in area.regions if r.type=='WINDOW')
                        with bpy.context.temp_override(area=area,region=reg):
                            bpy.ops.view3d.view_all(center=False)
        else:
            require(Path(bpy.data.filepath)==entry,'The checkout did not open in Blender')
    register(folder)
if __name__=='__main__':
    try:start(sys.argv[sys.argv.index('--')+1:])
    except Exception as failure:
        import traceback
        traceback.print_exc()
        if bpy.app.background:raise
        def error_dialog(self,context,message=str(failure)):
            self.layout.label(text=message[:135])
        bpy.context.window_manager.popup_menu(error_dialog,title='Asset Library 2 could not open the copy',icon='ERROR')

