"""Bake the exact UV-driven Blender colour node graphs on isolated planes.
Only the generated Hart House display is changed; never save the .blend.
"""
import bpy, sys, json, math, pathlib, time, numpy as np, hashlib
root=pathlib.Path(sys.argv[sys.argv.index("--")+1]).resolve()
root.mkdir(parents=True,exist_ok=False)
source=bpy.context.scene
originals={m.name:m for m in bpy.data.materials}
hidden=[{"name":o.name,"hideRender":o.hide_render,"displayType":o.display_type,"collections":[c.name for c in o.users_collection]} for o in source.objects if o.type=="MESH" and o.hide_render]
assert len(hidden)==66 and all(o["name"].startswith("COL_") and o["displayType"]=="WIRE" for o in hidden)
(root/"visibility.json").write_text(json.dumps({"sourceHash":hashlib.sha256(pathlib.Path(bpy.data.filepath).read_bytes()).hexdigest(),"hiddenRenderMeshes":hidden},indent=2),encoding="utf8")

bounds={}
for ob in source.objects:
    if ob.type!="MESH":continue
    uv=ob.data.uv_layers.active
    for face in ob.data.polygons:
        if face.material_index>=len(ob.data.materials):continue
        mat=ob.data.materials[face.material_index]
        if not mat:continue
        if not uv:raise ValueError("Material without UV: "+mat.name)
        if mat.name not in bounds:bounds[mat.name]=[[math.inf,math.inf],[-math.inf,-math.inf]]
        lo,hi=bounds[mat.name]
        for i in face.loop_indices:
            for j,v in enumerate(uv.data[i].uv):
                lo[j]=min(lo[j],v);hi[j]=max(hi[j],v)
scene=bpy.data.scenes.new("Texture bake only")
bpy.context.window.scene=scene
scene.render.engine="BLENDER_EEVEE_NEXT"
if hasattr(scene.eevee,'taa_render_samples'):scene.eevee.taa_render_samples=4
scene.render.threads_mode="FIXED"; scene.render.threads=6
scene.render.image_settings.file_format='JPEG'
scene.render.image_settings.quality=75
scene.render.resolution_percentage=100
scene.render.film_transparent=False
cam=bpy.data.cameras.new('UV raster camera');cam.type='ORTHO';cam.ortho_scale=1
camera=bpy.data.objects.new('UV raster camera',cam);scene.collection.objects.link(camera);scene.camera=camera;camera.location=(.5,.5,2)
# Explicit colour management; the output is base colour, not a lit render.
scene.view_settings.view_transform="Standard"
manifest=[]
for idx,(name,(lo,hi)) in enumerate(sorted(bounds.items())):
    original=originals[name]
    mat=original.copy()
    nodes,links=mat.node_tree.nodes,mat.node_tree.links
    principled=next(n for n in nodes if n.type=="BSDF_PRINCIPLED")
    incoming=principled.inputs["Base Color"].links
    if not incoming:raise ValueError("No procedural colour "+name)
    coord=next(n for n in nodes if n.type=="TEX_COORD")
    use=[l for l in links if l.from_node==coord]
    if not use or any(l.from_socket.name!="UV" for l in use):raise ValueError("Non-UV graph "+name)
    span=[max(hi[i]-lo[i],.001) for i in range(2)]
    dims=[2048 if name.startswith("Boards") or "oak" in name.lower() or name=="Cut moulding" else 1024]*2
    for i in range(2):
        pad=span[i]*2/dims[i];lo[i]-=pad;hi[i]+=pad
    span=[hi[i]-lo[i] for i in range(2)]
    mesh=bpy.data.meshes.new("Bake plane")
    mesh.from_pydata([(0,0,0),(1,0,0),(1,1,0),(0,1,0)],[],[(0,1,2,3)])
    mesh.update()
    ob=bpy.data.objects.new("Bake plane",mesh);scene.collection.objects.link(ob)
    mesh.materials.append(mat)
    coord_uv=mesh.uv_layers.new(name="SourceUV")
    bake_uv=mesh.uv_layers.new(name="BakeUV")
    for loop in mesh.loops:
        u,v=[(0,0),(1,0),(1,1),(0,1)][loop.vertex_index]
        coord_uv.data[loop.index].uv=(lo[0]+span[0]*u,lo[1]+span[1]*v)
        bake_uv.data[loop.index].uv=(u,v)
    mesh.uv_layers.active=bake_uv
    uvnode=nodes.new("ShaderNodeUVMap");uvnode.uv_map="SourceUV"
    for l in use:
        target=l.to_socket;links.remove(l);links.new(uvnode.outputs["UV"],target)
    base_source=principled.inputs["Base Color"].links[0].from_socket
    emit=nodes.new("ShaderNodeEmission");links.new(base_source,emit.inputs["Color"])
    out=next(n for n in nodes if n.type=="OUTPUT_MATERIAL" and n.is_active_output)
    links.new(emit.outputs[0],out.inputs["Surface"])
    path=root/f"{idx:02d}.jpg"
    scene.render.resolution_x=dims[0];scene.render.resolution_y=dims[1]
    scene.render.filepath=str(path)
    bpy.context.view_layer.objects.active=ob;ob.select_set(True)
    t=time.monotonic()
    status=bpy.ops.render.render(write_still=True)
    if "FINISHED" not in status:raise ValueError("Raster failed "+name)
    image=bpy.data.images.load(str(path))
    arr=np.empty(len(image.pixels),dtype=np.float32);image.pixels.foreach_get(arr)
    sample=arr.reshape(-1,4)[::max(1,len(arr)//(4*4096)),:3]
    distinct=len(np.unique(np.round(sample,5),axis=0))
    if distinct<8:raise ValueError("Flat raster "+name+" distinct="+str(distinct))
    if not path.is_file() or path.stat().st_size<1000:raise ValueError("Missing output "+name)
    manifest.append({"name":name,"low":lo,"high":hi,"file":path.name,"size":dims,"sampleColours":distinct,"bytes":path.stat().st_size})
    (root/"manifest.json").write_text(json.dumps(manifest,indent=2),encoding="utf8")
    print("RASTERED",name,dims,distinct,path.stat().st_size,round(time.monotonic()-t,2),flush=True)
    bpy.data.objects.remove(ob,do_unlink=True);bpy.data.meshes.remove(mesh);bpy.data.materials.remove(mat);bpy.data.images.remove(image)
print("BAKE_COMPLETE",len(manifest),flush=True)