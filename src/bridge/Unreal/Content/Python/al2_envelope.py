"""Side-by-side, single-use local transfers. Standard library only. No editor imports."""
import base64
import hashlib
import hmac
import json
import os
import re
import stat
import time
from pathlib import Path

_FIELDS = ('id','library','asset','revision','target','project','seal','operation')
_RID = re.compile(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}')
_SHA = re.compile('[a-f0-9]{64}')
def require(ok, message):
    if not ok:
        raise ValueError(message)

def checked(p, directory=False):
    p = Path(p)
    require(p.is_absolute() and not str(p).startswith('\\\\') and '..' not in p.parts, 'Expected a local absolute path')
    for part in [*reversed(p.parents),p]:
        meta = part.lstat()
        require(not (getattr(meta,'st_file_attributes',0) & 0x400 or stat.S_ISLNK(meta.st_mode)), 'Unsafe linked path')
    require((p.is_dir() if directory else p.is_file()) and p.resolve(strict=True)==p, 'Missing or redirected transfer file')
    return p

def small(p, limit=8*1024**2):
    path = checked(p)
    require(path.stat().st_size<=limit, 'Transfer metadata exceeds size limit')
    with path.open('rb') as f:
        value=f.read(limit+1)
        require(len(value)<=limit, 'Transfer file changed')
        return value

def stamp():
    return int(time.time()*1000)

def secret(root):
    key=small(root/'Bridge'/'session.key',32)
    require(len(key)==32, 'Invalid pairing key')
    return key

def read(root,path):
    env=json.loads(small(path))
    data=base64.b64decode(env['body'],validate=True)
    mac=hmac.new(secret(root),data,hashlib.sha256).hexdigest()
    require(isinstance(env['mac'],str) and hmac.compare_digest(mac,env['mac']), 'The request does not belong to this library')
    return json.loads(data)

def receipt(root,req,status,accepted,result):
    folder=checked(root/'Bridge'/'Receipts',True)
    data={key:req[key] for key in _FIELDS}
    data.update(schema=2,status=status,accepted=accepted,completed=stamp(),seq=req['seq'],settings=req['policy'],entry=req['entry'],result=result)
    raw=json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
    require(len(raw)<5*1024**2,'Report too large')
    env=dict(body=base64.b64encode(raw).decode(),mac=hmac.new(secret(root),raw,hashlib.sha256).hexdigest())
    scratch=folder/(req['id']+'.pending')
    with scratch.open('x',encoding='utf8') as fp:
        json.dump(env,fp)
        fp.flush()
        os.fsync(fp.fileno())
    os.rename(str(scratch),str(folder/(req['id']+'.json')))

def validate(root,request,target,project=''):
    root=checked(root,True)
    folder=checked(root/'Bridge'/'Requests',True)
    request=Path(request)
    require(request.parent==folder and request.suffix=='.alasset' and _RID.fullmatch(request.stem),'Choose a prepared request from this library')
    req=read(root,request)
    marker=json.loads(small(root/'library.json',4096))
    require(marker['schema']==2 and marker['product']=='Asset Library 2' and marker['id']==req['library'],'Different library')
    require(req['schema']==2 and req['id']==request.stem and req['role']=='source','Wrong request identity')
    require(req['target']==target and target in ('blender','unreal'),'Wrong destination')
    require((target=='blender' and not req['project'] and not project) or
            (target=='unreal' and project and checked(project)==checked(req['project'])),'Different Unreal project')
    require(_SHA.fullmatch(req['seal']) and all(re.fullmatch('[a-zA-Z0-9_-]{1,100}',req[k]) for k in ('asset','revision')),'Invalid revision identifiers')
    require(req['operation'] in (('append','link','import','texture') if target=='blender' else ('import','place','texture')),'Unexpected transfer operation')
    require(req['root']==('Pins' if req['operation']=='link' else 'Transfers'),'Incorrect transfer location')
    require(stamp()<=req['expires']<=stamp()+910000, 'Transfer expired. Prepare another in Asset Library.')
    require(not (request.with_suffix('.claim').exists() or (root/'Bridge'/'Receipts'/(req['id']+'.json')).exists()), 'Already accepted. Prepare a new transfer.')
    return req

def latest(root,target,project=''):
    root=checked(root,True)
    folder=root/'Bridge'/'Requests'
    if folder.is_dir():
        checked(folder,True)
        for p in sorted(folder.glob('*.alasset'),key=lambda x:x.lstat().st_mtime_ns,reverse=True):
            if p.with_suffix('.claim').exists():
                continue
            try:
                req=validate(root,p,target,project)
                return p,req
            except (OSError,ValueError,KeyError,TypeError):
                continue
    raise ValueError('No unused, unexpired request for this destination. Prepare one in Asset Library 2.')

def payload(root,req):
    # Bind the bytes and member set to the immutable source manifest. Editor processes
    # never open a catalogue for writing and never receive an object-store entry to edit.
    seal=req['seal']
    doc=small(root/'Objects'/seal[:2]/seal[2:],64*1024**2)
    require(hashlib.sha256(doc).hexdigest()==seal,'The source manifest changed')
    manifest=json.loads(doc)
    require(manifest['entry']==req['entry'] and manifest['state']!='incomplete','Invalid or incomplete source')
    originals={m['rel']:(m['hash'],m['bytes']) for m in manifest['members'] if m['role'] in ('entry','companion','dependency')}
    announced={m['rel']:(m['hash'],m['bytes']) for m in req['files']}
    require(announced==originals and len(req['files'])==len(originals) and req['entry'] in originals,'Payload does not match the source revision')
    directory=checked(root/req['root']/req['id'],True)
    on_disk=set()
    for parent,dirs,files in os.walk(directory,followlinks=False,onerror=lambda _:require(False,'Cannot enumerate transfer')):
        checked(parent,True)
        for d in dirs:
            checked(Path(parent)/d,True)
        for f in files:
            on_disk.add((Path(parent)/f).relative_to(directory).as_posix())
    require(on_disk==set(originals),'Missing or unexpected files in staged transfer')
    for rel,(digest,length) in originals.items():
        require(all(t and not t.endswith(('.', ' ')) and not re.search(r'[\x00-\x1f<>:"\\|?*]',t) for t in rel.split('/')),'Unsafe file in package')
        file=checked(directory/rel)
        require(file.is_relative_to(directory),'File outside transfer')
        before=file.stat()
        require(before.st_size==length and before.st_nlink==1,'Changed length or unsafe file link')
        result=hashlib.sha256()
        with file.open('rb') as fp:
            for block in iter(lambda:fp.read(1024**2),b''):
                result.update(block)
        require(file.stat().st_mtime_ns==before.st_mtime_ns and result.hexdigest()==digest,'File content changed. Prepare a fresh transfer.')
    return directory/req['entry']

def consume(root,request,target,apply,project=''):
    root=checked(root,True)
    path=Path(request)
    req=validate(root,path,target,project)
    accepted=stamp()
    require(accepted<=req['expires'],'Transfer has expired')
    with path.with_suffix('.claim').open('x',encoding='utf8') as log:
        log.write(str(accepted))
    try:
        entry=payload(root,req)
        status,result=apply(req,entry)
        require(status in ('imported','placed','linked','applied'), 'No valid result from editor')
    except Exception as exc:
        receipt(root,req,'failed',accepted,dict(error=str(exc)[:3000],review='Inspect the current editor before retrying.'))
        raise
    receipt(root,req,status,accepted,result)
    return status,result

