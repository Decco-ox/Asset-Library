"""Compact static GLB detail variants. Keep surviving mesh bytes and UVs unchanged.
Run only inside the existing restricted Blender worker on a verified preview copy.
"""
import copy, json, math, struct
from preview_image import dimensions, check_budget
import bpy, bmesh
from mathutils import Vector, Matrix, Quaternion

def require(ok, message):
    if not ok: raise ValueError(message)

def read_glb(path):
    require(path.stat().st_size<=100*1024**2,'Full preview exceeds input budget')
    raw=path.read_bytes()
    require(len(raw)>=28 and struct.unpack_from('<III',raw)==(0x46546c67,2,len(raw)), 'Invalid GLB')
    n,k=struct.unpack_from('<II',raw,12)
    require(k==0x4e4f534a and n+28<=len(raw), 'Invalid GLB JSON')
    doc=json.loads(raw[20:20+n])
    size,kind=struct.unpack_from('<II',raw,20+n)
    require(kind==0x004e4942 and size+28+n==len(raw),'Expected a single embedded GLB buffer')
    require(len(doc.get('buffers',[]))==1 and not doc['buffers'][0].get('uri'),'Expected self-contained GLB')
    require(not any(doc.get(k) for k in ('animations','skins','cameras')),'Animated or camera assets retain Full')
    allowed={'KHR_texture_transform','KHR_materials_unlit','KHR_materials_specular','KHR_materials_ior','KHR_materials_clearcoat','KHR_materials_transmission','KHR_materials_volume','KHR_materials_sheen','KHR_materials_emissive_strength'}
    require(set(doc.get('extensionsUsed',[]))<=allowed,'Compressed or specialised assets retain Full')
    require(all('sparse' not in a and 'bufferView' in a for a in doc['accessors']),'Sparse assets retain Full')
    require(all(p.get('mode',4)==4 and not p.get('targets') and not p.get('extensions') and 'POSITION' in p['attributes'] for m in doc['meshes'] for p in m['primitives']),'Only ordinary static triangle meshes can be reduced')
    require(all('bufferView' in im and im.get('mimeType') in ('image/jpeg','image/png') for im in doc.get('images',[])),'Only embedded JPEG/PNG images are supported')
    return doc,raw[28+n:]

def view_bytes(doc, binary, i):
    v=doc['bufferViews'][i]; start=v.get('byteOffset',0)
    require(v.get('buffer',0)==0 and 0<=start<=start+v['byteLength']<=len(binary),'Invalid buffer view')
    return binary[start:start+v['byteLength']]

def position_rows(doc,binary,i):
    a=doc['accessors'][i];v=doc['bufferViews'][a['bufferView']]
    require(a['type']=='VEC3' and a['componentType']==5126,'Non-float positions retain Full')
    data=view_bytes(doc,binary,a['bufferView']);off=a.get('byteOffset',0);stride=v.get('byteStride',12)
    require(a['count']<=2000000 and off+max(0,a['count']-1)*stride+12<=len(data),'Invalid position data')
    return [struct.unpack_from('<fff',data,off+k*stride) for k in range(a['count'])]

def aligned(b):
    b.extend(b'\0'*((-len(b))%4))

def append_view(doc,binary,data,target=None):
    aligned(binary); offset=len(binary);binary.extend(data)
    v={'buffer':0,'byteOffset':offset,'byteLength':len(data)}
    if target:v['target']=target
    doc['bufferViews'].append(v);return len(doc['bufferViews'])-1

def append_accessor(doc,binary,rows,kind,component,target,bounds=False):
    width={'VEC3':3,'VEC2':2,'SCALAR':1}[kind]
    buf=struct.pack('<'+({5126:'f',5125:'I',5123:'H'}[component])*(len(rows)*width),*(x for r in rows for x in r))
    a={'bufferView':append_view(doc,binary,buf,target),'componentType':component,'count':len(rows),'type':kind}
    if bounds:a.update(min=[min(r[i] for r in rows) for i in range(width)],max=[max(r[i] for r in rows) for i in range(width)])
    doc['accessors'].append(a);return len(doc['accessors'])-1

def roof_hull(doc,binary,primitives):
    # Replace the hundreds of individual slates with the exact outer roof envelope.
    coords=set()
    for p in primitives:
        if doc['materials'][p['material']]['name'].startswith('Horsham stone'):
            coords.update(position_rows(doc,binary,p['attributes']['POSITION']))
    require(len(coords)>4,'Missing roof surface')
    bm=bmesh.new()
    try:
        for co in sorted(coords):bm.verts.new(co)
        result=bmesh.ops.convex_hull(bm,input=list(bm.verts),use_existing_faces=False)
        unused=[v for v in result['geom_interior']+result['geom_unused'] if isinstance(v,bmesh.types.BMVert) and v.is_valid]
        if unused:bmesh.ops.delete(bm,geom=list(set(unused)),context='VERTS')
        bmesh.ops.triangulate(bm,faces=list(bm.faces))
        bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.normal_update()
        pos=[];norm=[]
        for face in bm.faces:
            # The gable faces belong to the original wall/timber meshes. Keep only the upward roof slopes.
            if face.normal.y<.25:continue
            require(len(face.verts)==3,'Invalid roof triangle')
            for loop in face.loops:pos.append(tuple(loop.vert.co));norm.append(tuple(face.normal))
        require(0<len(pos)<20000,'Invalid simplified roof')
    finally:bm.free()
    material=len(doc['materials'])
    doc['materials'].append({'name':'Horsham roof – simplified slate surface','doubleSided':True,
      'pbrMetallicRoughness':{'baseColorFactor':[.20,.17,.13,1],'metallicFactor':0,'roughnessFactor':.86}})
    return {'attributes':{'POSITION':append_accessor(doc,binary,pos,'VEC3',5126,34962,True),
          'NORMAL':append_accessor(doc,binary,norm,'VEC3',5126,34962)},
      'indices':append_accessor(doc,binary,[(i,) for i in range(len(pos))],'SCALAR',5125,34963),
      'material':material}

def attribute_rows(doc,binary,i):
    a=doc['accessors'][i];v=doc['bufferViews'][a['bufferView']]
    sizes={'SCALAR':1,'VEC2':2,'VEC3':3}
    formats={5126:('f',4),5125:('I',4),5123:('H',2),5121:('B',1)}
    width=sizes[a['type']];fmt,bytes_per=formats[a['componentType']]
    data=view_bytes(doc,binary,a['bufferView']);off=a.get('byteOffset',0);stride=v.get('byteStride',width*bytes_per)
    require(0<a['count']<=2000000 and off+max(0,a['count']-1)*stride+width*bytes_per<=len(data),'Invalid or oversized attribute data')
    return [struct.unpack_from('<'+fmt*width,data,off+k*stride) for k in range(a['count'])]

def reduce_component(pos,uv,norm,faces,ratio,error):
    # Collapse a single real connected component, never a collection of disconnected
    # bricks or roof tiles. Preserve loop UVs; refuse a new open edge or large shape error.
    from mathutils.bvhtree import BVHTree
    unique={};verts=[];face_indices=[]
    for tri in faces:
        face=[]
        for idx in tri:
            key=pos[idx]
            if key not in unique:unique[key]=len(verts);verts.append(key)
            face.append(unique[key])
        if len(set(face))!=3:return None
        face_indices.append(tuple(face))
    edges={}
    for tri in face_indices:
        for a,b in zip(tri,(tri[1],tri[2],tri[0])):
            k=tuple(sorted((a,b)));edges[k]=edges.get(k,0)+1
    # Open panels are legitimate, but their perimeter must remain intact.
    boundary={verts[i] for key,count in edges.items() if count==1 for i in key}
    if any(c>2 for c in edges.values()):return None
    mesh=bpy.data.meshes.new('LOD component');obj=None;new=None
    try:
        mesh.from_pydata(verts,[],face_indices);mesh.update()
        if len(mesh.polygons)!=len(faces):return None
        uvl=mesh.uv_layers.new(name='UVMap')
        for poly,tri in zip(mesh.polygons,faces):
            poly.use_smooth=True
            for loop,idx in zip(poly.loop_indices,tri):uvl.data[loop].uv=uv[idx]
        # Keep hard normals where authored (modifier retains the actual loop UVs).
        try:mesh.normals_split_custom_set([norm[idx] for tri in faces for idx in tri])
        except Exception:return None
        obj=bpy.data.objects.new('LOD component',mesh);bpy.context.collection.objects.link(obj)
        mod=obj.modifiers.new('Component LOD','DECIMATE');mod.ratio=ratio;mod.use_collapse_triangulate=True
        deps=bpy.context.evaluated_depsgraph_get();ev=obj.evaluated_get(deps)
        new=bpy.data.meshes.new_from_object(ev,depsgraph=deps,preserve_all_data_layers=True)
        new.calc_loop_triangles()
        if not 0<len(new.loop_triangles)<len(faces) or not new.uv_layers:return None
        verts2=[tuple(v.co) for v in new.vertices];tris2=[tuple(t.vertices) for t in new.loop_triangles]
        e2={}
        for tri in tris2:
            for a,b in zip(tri,(tri[1],tri[2],tri[0])):
                k=tuple(sorted((a,b)));e2[k]=e2.get(k,0)+1
        if any(c>2 for c in e2.values()):return None
        perimeter={verts2[i] for key,count in e2.items() if count==1 for i in key}
        if bool(boundary)!=bool(perimeter):return None
        side=max(max(v[k] for v in verts)-min(v[k] for v in verts) for k in range(3))
        if side<=0:return None
        tol=side*error
        if boundary!=perimeter:
            # Allow removal of redundant collinear boundary points, not a
            # shortened or punctured surface. Check both directions and loop counts.
            oldedges=[key for key,c in edges.items() if c==1]
            newedges=[key for key,c in e2.items() if c==1]
            def chains(es):
                links={}
                for a,b in es:links.setdefault(a,set()).add(b);links.setdefault(b,set()).add(a)
                groups=0
                while links:
                    stack=[next(iter(links))];groups+=1
                    while stack:
                        u=stack.pop()
                        if u in links:stack.extend(links.pop(u))
                return groups
            if chains(oldedges)!=chains(newedges) or max(len(oldedges),len(newedges))>1000:return None
            def follows(points,vs,es):
                spans=[(Vector(vs[a]),Vector(vs[b])) for a,b in es]
                for pos in points:
                    v=Vector(pos);near=False
                    for a,b in spans:
                        delta=b-a;d=delta.length_squared
                        t=max(0,min(1,(v-a).dot(delta)/d)) if d else 0
                        if (v-(a+t*delta)).length<=tol*.35:near=True;break
                    if not near:return False
                return True
            if not follows(boundary,verts2,newedges) or not follows(perimeter,verts,oldedges):return None
        oldtree=BVHTree.FromPolygons(verts,face_indices,all_triangles=True);newtree=BVHTree.FromPolygons(verts2,tris2,all_triangles=True)
        for points,tree in ((verts,newtree),(verts2,oldtree)):
            for v in points:
                nearest=tree.find_nearest(Vector(v))
                if nearest[0] is None or nearest[3]>tol:return None
        result=[]
        uvdata=new.uv_layers.active.data
        for tri in new.loop_triangles:
            row=[]
            for loop,vi in zip(tri.loops,tri.vertices):
                no=tuple(new.corner_normals[loop].vector)
                row.append((verts2[vi],no,tuple(uvdata[loop].uv)))
            result.append(row)
        return result
    finally:
        if new:bpy.data.meshes.remove(new)
        if obj:bpy.data.objects.remove(obj,do_unlink=True)
        bpy.data.meshes.remove(mesh)

def simplify_primitive(doc,binary,p,level,budget):
    attrs=p['attributes']
    if set(attrs)!={'POSITION','NORMAL','TEXCOORD_0'} or 'indices' not in p:return p
    count=doc['accessors'][p['indices']]['count']//3
    if count<96 or count>120000 or budget[0]<=0:return p
    if any(doc['accessors'][a]['componentType']!=5126 for a in attrs.values()):return p
    pos=attribute_rows(doc,binary,attrs['POSITION']);norm=attribute_rows(doc,binary,attrs['NORMAL']);uv=attribute_rows(doc,binary,attrs['TEXCOORD_0'])
    ix=attribute_rows(doc,binary,p['indices']);faces=[tuple(v[0] for v in ix[k:k+3]) for k in range(0,len(ix),3)]
    # Connectivity across UV/normal seams is based on identical positions.
    parent=list(range(len(pos)));seen={}
    def find(x):
        while parent[x]!=x:parent[x]=parent[parent[x]];x=parent[x]
        return x
    def union(a,b):
        a,b=find(a),find(b)
        if a!=b:parent[b]=a
    for i,co in enumerate(pos):
        if co in seen:union(i,seen[co])
        else:seen[co]=i
    for a,b,c in faces:union(a,b);union(a,c)
    groups={}
    for face in faces:groups.setdefault(find(face[0]),[]).append(face)
    ratio,error=(.76,.006) if level=='standard' else (.44,.018)
    reduced={};changed=False
    for key,group in sorted(groups.items(),key=lambda x:-len(x[1])):
        if len(group)<96 or budget[0]<=0:break
        budget[0]-=1
        simplified=reduce_component(pos,uv,norm,group,ratio,error)
        if simplified:reduced[key]=simplified;changed=True
    if not changed:return p
    # Unreduced components are copied byte-for-byte at the attribute value level.
    # Compact the result into indexed triangles, retaining distinct UV and normal seams.
    indices=[];positions=[];normals=[];uvs=[];lookup={}
    for key,group in groups.items():
        rows=reduced.get(key)
        if rows is None:rows=[[(pos[i],norm[i],uv[i]) for i in face] for face in group]
        for face in rows:
            for row in face:
                if row not in lookup:
                    lookup[row]=len(positions);positions.append(row[0]);normals.append(row[1]);uvs.append(row[2])
                indices.append((lookup[row],))
    result=copy.deepcopy(p)
    result['attributes']={'POSITION':append_accessor(doc,binary,positions,'VEC3',5126,34962,True),
                          'NORMAL':append_accessor(doc,binary,normals,'VEC3',5126,34962),
                          'TEXCOORD_0':append_accessor(doc,binary,uvs,'VEC2',5126,34962)}
    result['indices']=append_accessor(doc,binary,indices,'SCALAR',5123 if len(positions)<=65536 else 5125,34963)
    def geometry_bytes(primitive):
        ids=[*primitive['attributes'].values(),primitive['indices']]
        views={doc['accessors'][i]['bufferView'] for i in ids}
        return sum(doc['bufferViews'][i]['byteLength'] for i in views)
    # Avoid expanding geometry merely to reduce the number of triangles.
    return result if geometry_bytes(result)<geometry_bytes(p) else p

def node_transforms(doc):
    nodes=doc['nodes']; parents={c:i for i,n in enumerate(nodes) for c in n.get('children',[])}
    cache={}
    def world(i):
        if i in cache:return cache[i]
        n=nodes[i]
        if 'matrix' in n:
            a=n['matrix'];m=Matrix([a[k::4] for k in range(4)])
        else:
            q=n.get('rotation',[0,0,0,1])
            m=Matrix.LocRotScale(Vector(n.get('translation',[0,0,0])),Quaternion((q[3],*q[:3])),Vector(n.get('scale',[1,1,1])))
        cache[i]=world(parents[i])@m if i in parents else m
        return cache[i]
    return [world(i) for i in range(len(nodes))]

def extent(doc,binary):
    matrices=node_transforms(doc); boxes={}
    for i,n in enumerate(doc['nodes']):
        if 'mesh' not in n:continue
        points=[]
        for p in doc['meshes'][n['mesh']]['primitives']:
            a=doc['accessors'][p['attributes']['POSITION']]
            lo,hi=a.get('min'),a.get('max')
            if lo is None or hi is None:
                rows=position_rows(doc,binary,p['attributes']['POSITION']);lo=[min(r[k] for r in rows) for k in range(3)];hi=[max(r[k] for r in rows) for k in range(3)]
            for x in (lo[0],hi[0]):
                for y in (lo[1],hi[1]):
                    for z in (lo[2],hi[2]): points.append(matrices[i]@Vector((x,y,z)))
        if points:boxes[i]=([min(p[k] for p in points) for k in range(3)],[max(p[k] for p in points) for k in range(3)])
    require(boxes,'No usable mesh bounds')
    lo=[min(b[0][k] for b in boxes.values()) for k in range(3)]
    hi=[max(b[1][k] for b in boxes.values()) for k in range(3)]
    return boxes,[hi[k]-lo[k] for k in range(3)]

def compact(doc,binary,output,level,max_side):
    # Copy only live accessors and views verbatim; texture pixels are scaled
    # separately. This avoids loss of normals, UVs and materials in GLB re-export.
    indices=sorted({n['mesh'] for n in doc['nodes'] if 'mesh' in n})
    meshes=[doc['meshes'][i] for i in indices]; remap={i:k for k,i in enumerate(indices)}
    for n in doc['nodes']:
        if 'mesh' in n:n['mesh']=remap[n['mesh']]
    doc['meshes']=meshes
    # Drop material/texture resources no remaining primitive references, while
    # preserving every texture index in the supported PBR material extensions.
    used=sorted({p['material'] for m in meshes for p in m['primitives'] if 'material' in p})
    if 'materials' in doc:
        doc['materials']=[doc['materials'][i] for i in used]
        material_map={i:k for k,i in enumerate(used)}
        for m in meshes:
            for p in m['primitives']:
                if 'material' in p:p['material']=material_map[p['material']]
    refs=[]
    def textures(obj):
        if not isinstance(obj,dict):return
        for key,val in obj.items():
            if key.endswith('Texture') and isinstance(val,dict) and 'index' in val:refs.append(val)
            elif isinstance(val,dict):textures(val)
    for material in doc.get('materials',[]):textures(material)
    used_textures=sorted({r['index'] for r in refs})
    if 'textures' in doc:
        doc['textures']=[doc['textures'][i] for i in used_textures]
        tm={i:k for k,i in enumerate(used_textures)}
        for ref in refs:ref['index']=tm[ref['index']]
    used_images=sorted({t['source'] for t in doc.get('textures',[])})
    if 'images' in doc:
        doc['images']=[doc['images'][i] for i in used_images]
        im={i:k for k,i in enumerate(used_images)}
        for t in doc.get('textures',[]):t['source']=im[t['source']]
    access=sorted({a for m in meshes for p in m['primitives'] for a in [*p['attributes'].values(),*([p['indices']] if 'indices' in p else [])]})
    old=doc['accessors'];doc['accessors']=[old[i] for i in access];remap={i:k for k,i in enumerate(access)}
    for m in meshes:
        for p in m['primitives']:
            p['attributes']={k:remap[i] for k,i in p['attributes'].items()}
            if 'indices' in p:p['indices']=remap[p['indices']]
    live=sorted({a['bufferView'] for a in doc['accessors']}|{im['bufferView'] for im in doc.get('images',[])})
    output_bin=bytearray();views=[];remap={}
    image_views={im['bufferView']:im for im in doc.get('images',[])}
    data_views=set()
    for material in doc.get('materials',[]):
        for ref in (material.get('normalTexture'),material.get('occlusionTexture'),material.get('pbrMetallicRoughness',{}).get('metallicRoughnessTexture')):
            if ref is not None:
                texture=doc['textures'][ref['index']]
                data_views.add(doc['images'][texture['source']]['bufferView'])
    scratch=output.parent/'tmp';scratch.mkdir(exist_ok=True)
    for i in live:
        original=view_bytes(doc,binary,i);data=original
        if i in image_views:
            im=image_views[i];ext='.jpg' if im['mimeType']=='image/jpeg' else '.png'
            src=scratch/(str(i)+'-source'+ext);dst=scratch/(level+'-'+str(i)+ext)
            expected_size=dimensions(data,im['mimeType'])
            src.write_bytes(data)
            img=bpy.data.images.load(str(src),check_existing=False)
            try:
                w,h=img.size;require((w,h)==expected_size,'Decoded image dimensions disagree with the header')
                limit=max(max_side,512) if i in data_views else max_side
                if i in data_views:img.colorspace_settings.name='Non-Color'
                if max(w,h)>limit:
                    factor=limit/max(w,h);img.scale(max(1,round(w*factor)),max(1,round(h*factor)))
                    img.filepath_raw=str(dst);img.file_format='JPEG' if ext=='.jpg' else 'PNG';img.save()
                    resized=dst.read_bytes()
                    if len(resized)<len(data):data=resized
            finally:bpy.data.images.remove(img)
        aligned(output_bin);v=copy.deepcopy(doc['bufferViews'][i]);v['byteOffset']=len(output_bin);v['byteLength']=len(data)
        remap[i]=len(views);views.append(v);output_bin.extend(data)
    for a in doc['accessors']:a['bufferView']=remap[a['bufferView']]
    for im in doc.get('images',[]):im['bufferView']=remap[im['bufferView']]
    doc['bufferViews']=views;aligned(output_bin);doc['buffers']=[{'byteLength':len(output_bin)}]
    j=bytearray(json.dumps(doc,ensure_ascii=False,separators=(',',':')).encode('utf-8'));j.extend(b' '*((-len(j))%4))
    output.write_bytes(struct.pack('<IIIII',0x46546c67,2,28+len(j)+len(output_bin),len(j),0x4e4f534a)+j+struct.pack('<II',len(output_bin),0x004e4942)+output_bin)

def generate(src,out,profile):
    master,original=read_glb(src)
    check_budget((view_bytes(master,original,im['bufferView']),im['mimeType']) for im in master.get('images',[]))
    _,dims=extent(master,original)
    def triangles(doc):
        return sum((doc['accessors'][p['indices']]['count'] if 'indices' in p else doc['accessors'][p['attributes']['POSITION']]['count'])//3 for m in doc['meshes'] for p in m['primitives'])
    baseline=triangles(master);reports=[]
    require(baseline>=500,'This preview is already small')
    maxdim=max(dims)
    require(maxdim>0 and all(math.isfinite(v) for v in dims),'Degenerate or non-finite model')
    sizes=[('standard',512),('basic',128)] if profile=='hart-house' else [('standard',1024),('basic',256)]
    for level,max_side in sizes:
        doc=copy.deepcopy(master);binary=bytearray(original)
        if profile=='hart-house':
            # All retained primitives (including window lead in Standard) are untouched.
            for n in doc['nodes']:
                if 'mesh' not in n:continue
                name=n.get('name','');mesh=doc['meshes'][n['mesh']]
                if name.startswith(('16   Linenfold','18   Oak pins')):
                    del n['mesh'];continue
                primes=mesh['primitives']
                unwanted={'Ochre','Smithwork'} if level=='standard' else {'Ochre','Smithwork','Lead'}
                primes=[p for p in primes if doc['materials'][p['material']]['name'] not in unwanted]
                if level=='basic' and name in ('07   West roof','08   East roof','09   Hall roof.001','10   Porch.002'):
                    primes=[p for p in primes if not doc['materials'][p['material']]['name'].startswith('Horsham stone')]+[roof_hull(doc,binary,mesh['primitives'])]
                if primes:mesh['primitives']=primes
                else:del n['mesh']
        else:
            # Generic static meshes are simplified component by component with
            # perimeter and bidirectional surface-error checks, not blind face removal.
            budget=[160]
            for mesh in doc['meshes']:
                mesh['primitives']=[simplify_primitive(doc,binary,p,level,budget) for p in mesh['primitives']]
            if level=='basic':
                # Basic is deliberately a blockout view: keep base colours but
                # omit fine relief/occlusion maps and avoid blurred specular patches.
                for material in doc.get('materials',[]):
                    material.pop('normalTexture',None);material.pop('occlusionTexture',None)
                    pbr=material.get('pbrMetallicRoughness')
                    if pbr and pbr.pop('metallicRoughnessTexture',None) is not None:
                        pbr['roughnessFactor']=max(.78,pbr.get('roughnessFactor',1))
                        pbr['metallicFactor']=0
        # Check dimensions before exporting. Nodes are retained even when a mesh is omitted.
        _,measured=extent(doc,binary)
        require(all(abs(a-b)<=max(.02,abs(a)*.06) for a,b in zip(dims,measured)),'LOD changed model dimensions')
        file=out/(level+'.glb');compact(doc,binary,file,level,max_side)
        count=triangles(doc)
        reports.append({'level':level,'profile':profile,'maxTextureSide':max_side,'info':{'bounds':measured,'triangles':count}})
        require(count<baseline,'No safe geometry reduction found; this model retains Full')
    require(reports[1]['info']['triangles']<reports[0]['info']['triangles'],'No distinct Basic reduction found; this model retains Full')
    return {'triangles':baseline,'bounds':dims},reports
