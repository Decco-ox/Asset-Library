"""Material stills from an isolated in-memory scene. No save or relink in an artist's file."""
import bpy, math
from mathutils import Vector
def render(job, out):
    ctx=bpy.context
    original=ctx.scene
    scene=bpy.data.scenes.new('Asset Library material preview')
    # Keep the original collections, instances, evaluated geometry and material node trees.
    for child in original.collection.children:scene.collection.children.link(child)
    for ob in original.collection.objects:scene.collection.objects.link(ob)
    ctx.window.scene=scene
    frame=original.frame_start
    scene.frame_set(frame)
    for ob in scene.objects:
        if ob.type=='LIGHT' and ob.library is None:ob.hide_render=True
    ctx.view_layer.update()
    graph=ctx.evaluated_depsgraph_get()
    low=Vector((1e30,)*3);high=-low
    visible=0
    for data in graph.object_instances:
        ob=data.object
        if ob.hide_render or ob.type not in ('MESH','CURVE','SURFACE','FONT','META','VOLUME','CURVES','POINTCLOUD'):continue
        if ob.type=='MESH' and len(ob.data.vertices)==0:continue
        visible+=1
        if visible>300000:raise ValueError('Too many instances for this preview')
        for co in ob.bound_box:
            pt=data.matrix_world @ Vector(co)
            if not all(math.isfinite(k) for k in pt):raise ValueError('Invalid coordinates in preview')
            for i in range(3):
                low[i]=min(low[i],pt[i]);high[i]=max(high[i],pt[i])
    mid=(low+high)*.5
    span=(high-low).length
    if not visible or not 1e-7<span<1e9:raise ValueError('No safely frameable geometry for this scene')
    def place(kind, obj, xyz):
        item=bpy.data.objects.new(kind,obj);scene.collection.objects.link(item)
        item.location=mid+Vector(xyz)*span
        item.rotation_euler=(mid-item.location).to_track_quat('-Z','Y').to_euler()
        return item
    cam=bpy.data.cameras.new('Material preview')
    direction={'Front':(0,-2,0),'Three-quarter':(1.18,-1.9,.97),'High':(.98,-1.4,1.7)}[job['angle']]
    camera=place('Preview camera',cam,direction)
    scene.camera=camera
    cam.type='ORTHO';cam.clip_start=max(0.000001,span*.001);cam.clip_end=max(10,span*7)
    rotation=camera.rotation_euler.to_quaternion().inverted()
    points=[rotation@(Vector((x,y,z))-mid) for x in [low.x,high.x] for y in [low.y,high.y] for z in [low.z,high.z]]
    cam.ortho_scale=2.12*max(max(abs(p.x),abs(p.y)) for p in points)
    world=bpy.data.worlds.new('Soft studio')
    scene.world=world;world.use_nodes=True
    bg=world.node_tree.nodes.get('Background')
    bg.inputs['Color'].default_value=(.84,.86,.92,1)
    bg.inputs['Strength'].default_value=.55
    warm=job['light']=='Warm'
    strength=job['strength']
    for name,coords,power,width,rgb in [
            ('Key',(-.9,-1.3,1.7),70,1.15,(1,.77,.54) if warm else (1,.94,.86)),
            ('Fill',(1.3,-.8,.68),26,.98,(.7,.82,1)),
            ('Edge',(.45,1.28,1.32),66,1.05,(1,.87,.67) if warm else (.9,.95,1))]:
        lamp=bpy.data.lights.new(name,'AREA')
        lamp.shape='DISK';lamp.size=width*span
        lamp.energy=power*span*span*strength;lamp.color=rgb
        place(name,lamp,coords)
    scene.render.engine='CYCLES'
    scene.cycles.device='CPU';scene.cycles.samples=job['samples']
    scene.cycles.use_denoising=True;scene.cycles.max_bounces=6;scene.cycles.seed=7
    scene.render.resolution_x=scene.render.resolution_y=job['size']
    scene.render.resolution_percentage=100
    scene.render.use_compositing=False;scene.render.use_sequencer=False
    scene.render.film_transparent=True
    scene.render.image_settings.file_format='PNG'
    scene.render.image_settings.color_mode='RGBA';scene.render.image_settings.color_depth='8'
    scene.view_settings.view_transform='AgX'
    # Armatures, invisible helpers and widely rotated bounds can dominate the box.
    # Measure the silhouette and move the camera before the final high-quality pass.
    n=192
    scene.render.resolution_x=scene.render.resolution_y=n
    scene.cycles.samples=1;scene.cycles.use_denoising=False
    scene.render.filepath=str(out/'framing.png')
    if 'FINISHED' not in bpy.ops.render.render(write_still=True,scene=scene.name):
        raise RuntimeError('Camera framing could not be measured')
    probe=bpy.data.images.load(str(out/'framing.png'),check_existing=False)
    try:
        alpha=probe.pixels[:][3::4]
        visible_xy=[(k%n,k//n) for k,a in enumerate(alpha) if a>.015]
        if visible_xy:
            xs,ys=zip(*visible_xy)
            x0,x1,y0,y1=min(xs),max(xs)+1,min(ys),max(ys)+1
            if min(x0,y0,n-x1,n-y1)>=2 and max(x1-x0,y1-y0)>12:
                offset=Vector(((x0+x1)*.5/n-.5,(y0+y1)*.5/n-.5,0))*cam.ortho_scale
                camera.location+=camera.rotation_euler.to_quaternion() @ offset
                cam.ortho_scale*=max(.12,(max(x1-x0,y1-y0)+2)/n*1.115)
    finally:
        bpy.data.images.remove(probe)
    scene.render.filepath=str(out/'material.png')
    scene.render.resolution_x=scene.render.resolution_y=job['size']
    scene.cycles.samples=job['samples'];scene.cycles.use_denoising=True
    if 'FINISHED' not in bpy.ops.render.render(write_still=True,scene=scene.name):
        raise RuntimeError('Blender did not complete the material preview')
    return {'engine':'Cycles CPU','samples':scene.cycles.samples,'side':job['size'],'frame':frame,'light':job['light'],
            'angle':job['angle'],'instances':visible,'transparent':True,'view':'AgX','strength':strength}

