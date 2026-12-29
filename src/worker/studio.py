# Derived from the user's Asset Library v1 studio tools. Runs only on copies.
import bpy, math, random
from mathutils import Vector
ops=bpy.ops
ctx=bpy.context
def meshes():return [o for o in scene.objects if o.type=='MESH' and not o.hide_render]
def active(o):
    ops.object.select_all(action='DESELECT')
    o.hide_set(False)
    o.select_set(True)
    ctx.view_layer.objects.active=o
def material(name,color,glow=0):
    m=bpy.data.materials.new(name)
    m.use_nodes=True
    p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=color
    p.inputs['Roughness'].default_value=job.get('rough',.42)
    p.inputs['Metallic'].default_value=job.get('metal',0)
    p.inputs['Emission Color'].default_value=color
    p.inputs['Emission Strength'].default_value=glow
    m.diffuse_color=color
    if color[3]<1:
        p.inputs['Alpha'].default_value=color[3]
        m.surface_render_method='BLENDED'
    return m
def tint():
    return tuple((int(job['color'][i:i+2],16)/255)**2.2 for i in (1,3,5))+(1,)
def surface():
    m=material('Surface',tint())
    if job.get('texture'):
        n=m.node_tree.nodes.new('ShaderNodeTexImage')
        n.image=bpy.data.images.load(job['texture'])
        m.node_tree.links.new(n.outputs[0],m.node_tree.nodes.get('Principled BSDF').inputs['Base Color'])
    targets=meshes()
    if job.get('object'):
        targets=[o for o in targets if o.name==job['object']]
        if len(targets)!=1: raise ValueError('Select one material target')
    elif len(targets)>1 and not job.get('applyAll'): raise ValueError('Choose a mesh or explicitly select all meshes')
    for o in targets:
        if job.get('texture') and not o.data.uv_layers:raise ValueError('The target has no UV layer')
        if o.material_slots:
            idx=int(job.get('slot',0))
            if idx<0 or idx>=len(o.material_slots):raise ValueError('Choose an existing material slot')
            o.material_slots[idx].link='OBJECT'
            o.material_slots[idx].material=m
        else:
            if o.data.users>1: o.data=o.data.copy()
            o.data.materials.append(m)
def animate(o,a,b,frames,offset=0):
    for f,pos in [(1-offset,a),(frames+1-offset,b)]:
        o.location=pos
        o.keyframe_insert('location',frame=f)
    for c in o.animation_data.action.fcurves:
        for k in c.keyframe_points:k.interpolation='LINEAR'
        c.modifiers.new('CYCLES')
def effects(kind):
    rng=random.Random(37)
    scene.frame_start=1
    scene.frame_end=121
    if kind=='Water':
        ops.mesh.primitive_grid_add(x_subdivisions=52,y_subdivisions=52,size=5)
        o=ctx.object
        o.data.materials.append(material(kind,(.025,.38,.61,.83)))
        ops.object.shade_smooth()
        o.shape_key_add(name='Basis')
        for j in range(2):
            key=o.shape_key_add(name='Swell'+str(j))
            for v in key.data:
                x,y,z=v.co
                v.co.z=.085*math.sin(5*x+2*y+j*math.pi/2)+.045*math.sin(8*y-3*x+j*math.pi/2)
            key.slider_min=-1
            for i in range(0,121,5):
                key.value=math.sin(i*math.pi/30+j*math.pi/2)
                key.keyframe_insert('value',frame=i+1)
        return
    palette={'Fire':[(1,.12,.008,.86),(1,.54,.025,.95)],'Smoke':[(.16,.18,.22,.18)],'Mist':[(.7,.84,.9,.085)],'Rain':[(.42,.64,.86,.7)],'Snow':[(.95,.98,1,1)],'Waterfall':[(.055,.49,.76,.6),(.62,.92,1,.8)]}
    mats=[material(kind,c,2 if kind=='Fire' else .12) for c in palette[kind]]
    u=rng.uniform
    for i in range(job.get('count',52)):
        x,y=u(-1,1),u(-1,1)
        if kind=='Fire': a,b,s,d=(x*.45,y*.45,0),(x*.14,y*.14,u(1,1.9)),(.13,.13,.36),30
        if kind=='Smoke':a,b,s,d=(x*.22,y*.22,0),(x*.7+.5,y*.7,3),(.43,.43,.49),120
        if kind=='Mist':a,b,s,d=(-3,y*2,u(0,.4)),(3,y*2,.3),(1.3,.52,.25),120
        if kind=='Waterfall':a,b,s,d=(x,y*.15,3),(x,y*.16+.46,0),(.079,.065,.59),20
        if kind=='Rain':a,b,s,d=(x*3,y*3,4),(x*3-.4,y*3,0),(.009,.009,.15),20
        if kind=='Snow':a,b,s,d=(x*3,y*3,4),(x*3+.8,y*3,0),(.035,)*3,120
        ops.mesh.primitive_ico_sphere_add(subdivisions=2,radius=u(.7,1.2))
        o=ctx.object
        o.name=kind
        o.scale=s
        o.data.materials.append(rng.choice(mats))
        animate(o,a,b,d,rng.randrange(d))
def rig():
    import numpy as np
    objects=meshes()
    if any(o.find_armature() for o in objects): raise ValueError('This model already has an armature')
    corners=[o.matrix_world@Vector(p) for o in objects for p in o.bound_box]
    lo=Vector([min(c[i] for c in corners) for i in range(3)])
    size=Vector([max(c[i] for c in corners) for i in range(3)])-lo
    if min(size)<.00001: raise ValueError('Rigging requires a 3D volume')
    ops.object.armature_add(enter_editmode=True)
    arm=ctx.object
    arm.location=(0,0,0)
    arm.name='Library Rig'
    bones=arm.data.edit_bones
    bones.remove(bones[0])
    seg=[]
    def bone(name,parent,a,b):
        e=bones.new(name)
        e.head=lo+Vector(a)*size
        e.tail=lo+Vector(b)*size
        if parent:e.parent=bones[parent]
        seg.append((name,np.array(e.head),np.array(e.tail)))
    hip=job['hip']
    quad=job['rig']=='Quadruped'
    root=(.5,.8 if quad else .5,hip)
    chest=(.5,.24 if quad else .5,.74 if quad else .8)
    bone('Spine',None,root,chest)
    bone('Neck','Spine',chest,(.5,.13 if quad else .5,.88))
    bone('Head','Neck',(.5,.13 if quad else .5,.88),(.5,0 if quad else .5,1))
    if quad:bone('Tail','Spine',root,(.5,1,hip+.1))
    for side,t in [('L',1),('R',-1)]:
        x=.5+t*(.26 if quad else .093)
        for front in [True,False]:
            y=(.24 if front else .78) if quad else .5
            if front and not quad:
                h=.8-job['slope']
                pts=[(.5+t*.11,.5,.8),(.5+t*.28,.5,(.8+h)/2),(.5+t*.43,.5,h),(.5+t*.5,.5,h)]
            else:pts=[(x,y,.72 if front else hip),(x,y-.04,.33),(x,y,.08),(x,y-.13,.015)]
            parent='Spine'
            for i,label in enumerate(['UpperArm','Forearm','Hand'] if front else ['Thigh','Shin','Foot']):
                bone(label+'.'+side,parent,pts[i],pts[i+1])
                parent=label+'.'+side
    ops.object.mode_set(mode='OBJECT')
    for o in objects:
        groups=[o.vertex_groups.get(n) or o.vertex_groups.new(name=n) for n,a,b in seg]
        points=np.empty(len(o.data.vertices)*3,dtype='f')
        o.data.vertices.foreach_get('co',points)
        mat=np.array(o.matrix_world)
        points=points.reshape(-1,3)@mat[:3,:3].T+mat[:3,3]
        for start in range(0,len(points),16000):
            ds=[]
            for n,a,b in seg:
                q=points[start:start+16000]-a
                v=b-a
                ds.append(np.linalg.norm(q-np.clip(q@v/(v@v),0,1)[:,None]*v,axis=1))
            dist=np.array(ds).T
            ids=np.argsort(dist)[:,:3]
            w=np.exp(-np.take_along_axis(dist,ids,axis=1)*42/max(size))
            w/=w.sum(axis=1)[:,None]
            for i,row in enumerate(ids):
                for j,k in enumerate(row):groups[k].add([start+i],float(w[i,j]),'REPLACE')
        o.modifiers.new('Skin','ARMATURE').object=arm
        world=o.matrix_world.copy()
        o.parent=arm
        o.matrix_world=world
def motion():
    arms=[o for o in scene.objects if o.type=='ARMATURE']
    if len(arms)!=1:raise ValueError('Select an asset with exactly one armature')
    arm=arms[0]
    arm.animation_data_create()
    name=job['clip']
    if name.startswith('Action / '):
        act=bpy.data.actions[name[9:]]
        arm.animation_data.action=act
        scene.frame_start,scene.frame_end=map(int,act.frame_range)
        return
    if arm.name!='Library Rig':raise ValueError('Procedural motion requires a Library Rig')
    arm.animation_data.action=bpy.data.actions.new(name)
    scene.frame_start=1
    scene.frame_end=49
    for i in range(9):
        p=i*math.pi/4
        for b in arm.pose.bones:
            n=b.name.lower()
            side=-1 if n.endswith('.r') else 1
            angle=0
            if name=='Walk':
                if 'thigh' in n:angle=.48*math.sin(p)*side
                elif 'shin' in n:angle=.55*max(0,math.cos(p)*side)
                elif 'upperarm' in n:angle=-.32*math.sin(p)*side
            elif name=='Nod' and 'head' in n:angle=.29*math.sin(p)
            elif name=='Idle' and ('spine' in n or b.parent is None):angle=.046*math.sin(p)
            if angle or i==0:
                b.rotation_mode='XYZ'
                b.rotation_euler.x=angle
                b.keyframe_insert('rotation_euler',frame=1+i*6)
            elif b.rotation_mode=='XYZ':
                b.rotation_euler.x=0
                b.keyframe_insert('rotation_euler',frame=1+i*6)

def apply(request):
    global job, scene
    job=request
    mode=job["mode"]
    scene=ctx.scene
    if mode=='Effect':effects(job['kind'])
    if mode=='Primitive':
        {'Cube':ops.mesh.primitive_cube_add,'Sphere':ops.mesh.primitive_uv_sphere_add,'Cylinder':ops.mesh.primitive_cylinder_add,'Plane':ops.mesh.primitive_plane_add}[job['kind']]()
        surface()
    if mode=='Material':surface()
    if mode=='Rig':rig()
    if mode=='Animation':motion()
    if mode in ('Physics','Optimise'):
        for o in meshes():
            active(o)
            if mode=='Optimise':
                if o.data.shape_keys or o.find_armature(): raise ValueError('Optimisation is disabled for rigged meshes or shape keys')
                m=o.modifiers.new('Reduction','DECIMATE')
                m.ratio=job['ratio']
                ops.object.modifier_apply(modifier=m.name)
            else:
                if not o.rigid_body:ops.rigidbody.object_add()
                o.rigid_body.type=job['body']
                o.rigid_body.collision_shape=job['shape']
                o.rigid_body.mass=job['mass']
                o.rigid_body.friction=job['friction']
