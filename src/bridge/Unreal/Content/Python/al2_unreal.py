"""Editor-only, project-scoped transfer for Windows Unreal Editor 5.9."""
from pathlib import Path
import json
import importlib.util
import unreal as ue

location=Path(__file__).resolve()
spec=importlib.util.spec_from_file_location('al2_envelope',location.with_name('al2_envelope.py'))
envelope=importlib.util.module_from_spec(spec)
spec.loader.exec_module(envelope)
require=envelope.require
PLUGIN='2.0.0-preview.1'

def project_location():
    project_dir=Path(ue.Paths.convert_relative_path_to_full(ue.Paths.project_dir())).resolve()
    require(project_dir==location.parents[4],'The active project and plugin do not match')
    config=json.loads(envelope.small(project_dir/'Saved'/'AssetLibrary2'/'link.json',8192))
    project=envelope.checked(config['project'])
    require(config.get('schema')==1 and project.parent==project_dir and project.suffix.lower()=='.uproject','This pairing has moved')
    require(project.stem.lower()==ue.SystemLibrary.get_game_name().lower(),'The selected project is not open')
    root=envelope.checked(config['root'],True)
    marker=json.loads(envelope.small(root/'library.json',4096))
    require(marker['id']==config['library'] and marker['schema']==2,'Project pairing does not match the connected library')
    version=str(ue.SystemLibrary.get_engine_version())
    require(version.startswith('5.9.'),'Only the Unreal Editor 5.9 profile is enabled for this build')
    return project,root,version

def current():
    project,root,_=project_location()
    return envelope.latest(root,'unreal',project)

def selection():
    actors=ue.get_editor_subsystem(ue.EditorActorSubsystem)
    selected=actors.get_selected_level_actors()
    require(len(selected)==1,'Select one actor with one static mesh component before applying a texture')
    components=selected[0].get_components_by_class(ue.StaticMeshComponent)
    require(len(components)==1,'Choose one actor with a single static mesh component')
    return selected[0],components[0]

def new_material(texture,folder):
    tools=ue.AssetToolsHelpers.get_asset_tools()
    name='M_'+texture.get_name()
    require(not ue.EditorAssetLibrary.does_asset_exist(folder+'/'+name),'Material already exists')
    mat=tools.create_asset(name,folder,ue.Material,ue.MaterialFactoryNew())
    require(mat,'Could not create the material')
    lib=ue.MaterialEditingLibrary
    expr=lib.create_material_expression(mat,ue.MaterialExpressionTextureSample,-350,0)
    expr.set_editor_property('texture',texture)
    require(lib.connect_material_property(expr,'RGB',ue.MaterialProperty.MP_BASE_COLOR),'Could not connect texture to base colour')
    lib.recompile_material(mat)
    return mat

def optional(fn):
    try:return fn()
    except Exception:return None

def mesh_details(mesh):
    service=ue.get_editor_subsystem(ue.StaticMeshEditorSubsystem)
    data=dict(asset=mesh.get_path_name(),slots=[str(t.material_slot_name) for t in mesh.get_editor_property('static_materials')])
    data['lods']=optional(lambda:service.get_lod_count(mesh))
    data['verticesLOD0']=optional(lambda:service.get_number_verts(mesh,0))
    data['uvChannelsLOD0']=optional(lambda:service.get_num_uv_channels(mesh,0))
    data['simpleCollisions']=optional(lambda:service.get_simple_collision_count(mesh))
    data['sockets']=optional(lambda:[str(t.socket_name) for t in mesh.get_editor_property('sockets')])
    data['boundsCM']=optional(lambda:[float(c) for c in mesh.get_bounds().box_extent.to_tuple()])
    return data

def apply(req,path):
    project,root,engine=project_location()
    op=req['operation']
    slot=req['policy']['slot']
    require(path.suffix.lower() in (('.png','.jpg','.jpeg') if op=='texture' else ('.glb','.fbx','.obj')),'File type does not match operation')
    if op=='texture':
        actor,component=selection()
        require(0<=slot<component.get_num_materials(),'Material slot is outside the selected mesh')
        before=component.get_material(slot)
    dest='/Game/AssetLibrary2/Staging/V_'+req['revision'].replace('-','')[:20]+'/T_'+req['id'].replace('-','')[:20]
    lib=ue.EditorAssetLibrary
    require(not lib.does_directory_exist(dest),'The project destination exists. No existing content will be overwritten.')
    task=ue.AssetImportTask()
    for name,value in dict(filename=str(path),destination_path=dest,automated=True,save=False,replace_existing=False,replace_existing_settings=False).items():
        task.set_editor_property(name,value)
    ue.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])
    names=list(task.get_editor_property('imported_object_paths') or lib.list_assets(dest))
    require(names,'No content was imported. Inspect the Unreal Output Log for importer warnings.')
    require(all(str(n).startswith(dest+'/') for n in names),'Importer reported content outside the requested staging folder')
    assets=[lib.load_asset(n) for n in names]
    require(all(assets),'An imported asset could not be loaded')
    meshes=[a for a in assets if isinstance(a,ue.StaticMesh)]
    require(not any(isinstance(a,(ue.SkeletalMesh,ue.AnimSequence)) for a in assets),'Skeletal assets require manual import. Review staging before saving.')
    formats=sorted({str(a.get_class().get_name()) for a in assets})
    importers=set()
    for a in assets:
        result=optional(lambda:a.get_editor_property('asset_import_data').get_class().get_name())
        if result:importers.add(str(result))
    report=dict(editor='Unreal Editor',engine=engine,plugin=PLUGIN,profile='static mesh or base-colour texture',
                dest=dest,files=[str(n) for n in names],kinds=formats,importData=sorted(importers),
                options={'automated':True,'save':False,'replace':False,'importer':'Project default for '+path.suffix},
                units='centimetres',meshes=[mesh_details(m) for m in meshes],warnings=[
                'Inspect scale, pivots, slots, shading, collision and LODs. The editor may merge geometry or generate assets.',
                'Staged assets are unsaved. Review importer warnings and save deliberately.'])
    status='imported'
    if op=='texture':
        textures=[a for a in assets if isinstance(a,ue.Texture2D)]
        require(len(textures)==1,'Expected one texture')
        mat=new_material(textures[0],dest)
        require(selection()==(actor,component) and component.get_material(slot)==before,'Selection or material changed while importing')
        with ue.ScopedEditorTransaction('Apply library texture to selected material slot'):
            component.modify()
            component.set_material(slot,mat)
            require(component.get_material(slot)==mat,'The selected material could not be assigned')
        report.update(texture=textures[0].get_path_name(),material=mat.get_path_name(),slot=slot,
                      oldMaterial=before.get_path_name() if before else None,component=component.get_path_name(),actor=actor.get_path_name())
        status='applied'
    else:
        require(meshes,'No static mesh was produced. Review the staged import.')
        if op=='place':
            require(len(meshes)==1,'Multiple meshes were produced. Place them from staging after checking relative transforms.')
            actors=ue.get_editor_subsystem(ue.EditorActorSubsystem)
            with ue.ScopedEditorTransaction('Place imported asset at the world origin'):
                created=actors.spawn_actor_from_class(ue.StaticMeshActor,ue.Vector(0,0,0))
                require(created,'Actor placement failed. The imported content remains in staging.')
                component=created.get_component_by_class(ue.StaticMeshComponent)
                if not component or not component.set_static_mesh(meshes[0]):
                    actors.destroy_actor(created)
                    raise RuntimeError('Static mesh assignment failed. The imported content remains in staging.')
                created.set_actor_label(req['name'])
            report.update(actor=created.get_path_name(),placement=[0,0,0])
            status='placed'
    return status,report

def accept(request):
    project,root,engine=project_location()
    return envelope.consume(root,request,'unreal',apply,project)

def review():
    try:
        request,req=current()
        detail=req['name']+'  |  Revision '+str(req['seq'])+'\n'+req['entry']+'\n'+req['operation'].title()
        if req['operation']=='texture':
            actor,component=selection()
            detail+='\nChange base colour on '+actor.get_actor_label()+', component '+component.get_name()+', slot '+str(req['policy']['slot'])
        if req['operation']=='place':detail+='\nPlace one static mesh at the world origin.'
        detail+='\n\nImport trusted content into a new unsaved staging folder? Inspect the result before saving.'
        if ue.EditorDialog.show_message('Asset Library 2',detail,ue.AppMsgType.YES_NO)!=ue.AppReturnType.YES:
            return
        status,report=accept(request)
        ue.EditorAssetLibrary.sync_browser_to_objects(report['files'])
        ue.log('Asset Library 2 · '+status+' · '+report['dest'])
        ue.EditorDialog.show_message('Asset Library 2',status.title()+' · '+report['dest']+'\n\n'+'\n'.join(report['warnings']),ue.AppMsgType.OK)
    except Exception as exc:
        ue.log_error('Asset Library 2 · '+str(exc))
        ue.EditorDialog.show_message('Asset Library 2',str(exc)+'\nReview staged files before saving.',ue.AppMsgType.OK)

def register():
    menus=ue.ToolMenus.get()
    if not menus:return
    tools=menus.extend_menu('LevelEditor.MainMenu.Tools')
    sub=tools.add_sub_menu('AssetLibrary2','AssetLibrary2','AssetLibrary2','Asset Library 2')
    entry=ue.ToolMenuEntry(name='AssetLibrary2Accept',type=ue.MultiBlockType.MENU_ENTRY)
    entry.set_label('Review prepared transfer...')
    entry.set_tool_tip('Check the revision and operation before importing it into this project')
    entry.set_string_command(ue.ToolMenuStringCommandType.PYTHON,'','import asset_library_2_project as al2; al2.review()')
    sub.add_menu_entry('Import',entry)
    menus.refresh_all_widgets()
    ue.log('Asset Library 2 project tools loaded')

