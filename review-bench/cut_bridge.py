"""Local approval ledger and non-destructive Jianying draft handoff."""
import hashlib
import json
import os
import re
import threading
import time
import uuid
from functools import lru_cache
from pathlib import Path

LOCK = threading.RLock()
US = 1_000_000
LABEL = re.compile(r'段号版|镜头号版|时间码版|带段号|带时间码')
PREVIS = re.compile(r'白[膜模]预演|站位预演')
STYLES = {'重点': (1, .82, .24), '吐槽': (1, .61, .8), '对白': (1, 1, 1)}

def load(path, default):
    return json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else default

def tag(path):
    if not path.is_file():
        return None
    st = path.stat()
    return str(path), st.st_size, st.st_mtime_ns

@lru_cache(maxsize=512)
def media(key):
    import pyJianYingDraft as d
    v = d.VideoMaterial(key[0])
    return v.duration, v.width, v.height

@lru_cache(maxsize=24)
def digest(key):
    with open(key[0], 'rb') as f:
        return hashlib.file_digest(f,'sha256').digest()

@lru_cache(maxsize=32)
def match_clean(review, candidates):
    for marked, clean in candidates:
        if (review == marked or digest(review) == digest(marked)):
            a, b = media(review), media(clean)
            if a[1:] == b[1:] and abs(a[0]-b[0]) <= 50000:
                return Path(clean[0])
    return None

def source(p, reviewed):
    if not LABEL.search(reviewed.name):
        return reviewed
    name = LABEL.sub('干净版', reviewed.name)
    roots = [reviewed.parent]
    # Uploaded copies no longer record the original path. Verify the exact review
    # file in the project archive before accepting its paired clean master.
    if reviewed.drive:
        for folder in Path(reviewed.anchor).glob('[0-9][0-9][0-9][0-9][0-9][0-9]*'):
            stem = folder.name[6:].split('v')[0].strip('_ ')
            if len(stem) >= 3 and reviewed.name.startswith(stem):
                roots.extend(folder/sub for sub in ('审阅','成片输出'))
    pairs = [(tag(root/reviewed.name), tag(root/name)) for root in roots]
    return match_clean(tag(reviewed), tuple((a,b) for a,b in pairs if a and b))

def catalog(p):
    review = Path(p['videoPath'])
    if not review.is_file():
        raise ValueError('审阅文件已离线')
    rows = load(Path(p['notesPath']).parent/'段落.json',{}).get('segments',[])
    single = not rows
    if single:
        rows = [dict(start=0,end=media(tag(review))[0]/US,title=review.stem)]
    master = None
    if not PREVIS.search(review.name) and any(not r.get('video') for r in rows):
        master = source(p,review)
    result = []
    for i,r in enumerate(rows):
        direct = bool(r.get('video'))
        path = Path(r['video']) if direct else master
        start,end = round(r['start']*US),round(r['end']*US)
        issue = ''
        if PREVIS.search(review.name):
            issue = '预演只供查看'
        elif not path or not path.is_file() or LABEL.search(path.name) or PREVIS.search(path.name):
            issue = '缺少对应干净片' if not direct else '原段缺失或带标记'
        elif start < 0 or end <= start:
            issue = '段落时间无效'
        result.append(dict(i=i,title=r.get('title') or f'第{i+1}段',start=start,end=end,
                           file=str(path) if not issue else '',direct=direct,issue=issue))
    identity = [tag(review),result,[tag(Path(f)) for f in sorted({c['file'] for c in result if c['file']})]]
    version = hashlib.sha256(json.dumps(identity,ensure_ascii=False).encode()).hexdigest()
    return result,version,single

def state(store,p):
    rows,version,single = catalog(p)
    path = store.root/'data'/'cut'/ (hashlib.sha256(p['id'].encode()).hexdigest()+'.json')
    old = load(path,{})
    stale = bool(old and old['version']!=version)
    selected=[] if stale else old.get('selected',[])
    data = dict(id=p['id'],name=p['name'],version=version,revision=old.get('revision',0),
                single=single,stale=stale,rows=rows,selected=selected,
                complete=selected==list(range(len(rows))))
    return path,data

def materialize(data):
    clips=[]
    for i in data['selected']:
        c = data['rows'][i]
        if c['issue']:
            raise ValueError(c['issue'])
        length,w,h = media(tag(Path(c['file'])))
        start = 0 if c['direct'] else c['start']
        stop = length if c['direct'] or data['single'] else c['end']
        if stop>length+50000 or start>=min(stop,length):
            raise ValueError(c['title']+' 超出素材时间范围')
        clips.append(dict(**c,offset=start,duration=min(stop,length)-start,width=w,height=h))
    return clips

@lru_cache(maxsize=128)
def project_fps(key):
    from pymediainfo import MediaInfo
    tracks=MediaInfo.parse(key[0]).video_tracks
    rate=round(float(tracks[0].frame_rate or 30)) if tracks else 30
    return rate if rate in (24,25,30,50,60) else 30

def apply_edits(originals, edits):
    """Resolve a browser edit list only against the approved source ranges."""
    if not isinstance(edits,list) or not 1<=len(edits)<=2000:
        raise ValueError('粗剪需要 1 至 2000 个片段')
    sources={c['i']:c for c in originals}
    result=[]
    for i,item in enumerate(edits):
        if not isinstance(item,dict) or set(item)!={'src','offset','duration'}:
            raise ValueError('剪辑记录格式错误')
        src,start,length=item['src'],item['offset'],item['duration']
        if any(type(x)!=int for x in (src,start,length)) or src not in sources:
            raise ValueError('所选原段不可用')
        raw=sources[src]
        if length<=0 or start<raw['offset'] or start+length>raw['offset']+raw['duration']:
            raise ValueError('剪辑范围超出原段')
        result.append({**raw,'i':i,'offset':start,'duration':length})
    return result

def make_draft(name,clips,titles,root=None,project=None):
    import pyJianYingDraft as d
    if not clips:
        raise ValueError('请先在看片台确认整片')
    if root is None:
        root=Path(os.environ['LOCALAPPDATA'])/'JianyingPro/User Data/Projects/com.lveditor.draft'
    if not root.is_dir():
        raise ValueError('未找到剪映本机草稿目录')
    label = re.sub(r'[^\w.-]','_',Path(name).stem)[:42]+'_'+time.strftime('%m%d_%H%M%S')+'_'+uuid.uuid4().hex[:5]
    folder=d.DraftFolder(str(root))
    canvas=project or clips[0]
    fps=project_fps(tag(Path(canvas['file'])))
    script=folder.create_draft(label,canvas['width'],canvas['height'],fps=fps,allow_replace=False)
    video=script.append_track(d.TrackSpec(d.TrackType.video,'确认片段'))
    text=script.append_track(d.TrackSpec(d.TrackType.text,'花字')) if titles else None
    cursor=0
    sources={}
    for c in clips:
        if c['file'] not in sources:
            m=d.VideoMaterial(c['file'])
            sources[c['file']]=m
            script.add_material(m)
        span=d.Timerange(cursor,c['duration'])
        original=d.Timerange(c['offset'],c['duration'])
        script.add_segment(d.VideoSegment(sources[c['file']],span,source_timerange=original),video)
        for title in (t for t in titles if t['i']==c['i']):
            style=title['style']
            caption=d.TextSegment(title['text'],d.Timerange(cursor+title['at'],title['length']),
               style=d.TextStyle(size=7 if style=='对白' else 10,bold=True,align=1,color=STYLES[style]),
               border=d.TextBorder(width=40,color=(.09,.07,.16)),
               clip_settings=d.ClipSettings(transform_y={'上':.58,'中':0,'下':-.62}[title['position']]))
            if style!='对白':
                caption.add_animation(d.TextIntro.弹入,duration=min(240000,title['length']//2))
            script.add_segment(caption,text)
        cursor+=c['duration']
    script.save()
    doc=load(root/label/'draft_content.json',{})
    v=[s for t in doc['tracks'] if t['type']=='video' for s in t['segments']]
    count=sum(len(t['segments']) for t in doc['tracks'] if t['type']=='text')
    pos=0
    if len(v)!=len(clips) or count!=len(titles) or doc['duration']!=cursor:
        raise ValueError('草稿回读数量或时长不符')
    for c,m in zip(clips,v):
        if m['source_timerange']!={'start':c['offset'],'duration':c['duration']} or m['target_timerange']!={'start':pos,'duration':c['duration']}:
            raise ValueError('草稿回读时间码不符')
        pos+=c['duration']
    return dict(name=label,count=len(v),titles=count,duration=cursor)

def check_titles(clips,titles):
    if not isinstance(titles,list) or len(titles)>500:
        raise ValueError('花字列表异常')
    ends={}
    lengths={c['i']:c['duration'] for c in clips}
    for t in sorted(titles,key=lambda t:(t['i'],t['at'])):
        i,at,length=t['i'],t['at'],t['length']
        if (any(type(k)!=int for k in (i,at,length)) or i not in lengths or at<ends.get(i,0)
            or length<=0 or at+length>lengths[i] or t['style'] not in STYLES
            or t['position'] not in ('上','中','下') or not isinstance(t['text'],str)
            or not 0<len(t['text'].strip())<=100):
            raise ValueError('请检查花字的内容、时间或重叠区间')
        ends[i]=at+length

def handle(h,store,route,query,post=False):
    host=h.headers.get('Host')
    if (host not in ('127.0.0.1:'+str(h.server.server_port),'localhost:'+str(h.server.server_port))
        or (post and (h.headers.get('Origin')!='http://'+host or h.headers.get_content_type()!='application/json'))):
        return h.json({'error':'请使用本机入口'},403)
    try:
        body={}
        if post:
            size=int(h.headers.get('Content-Length',0))
            if not 0<size<=512000:
                raise ValueError('请求长度异常')
            body=json.loads(h.rfile.read(size))
        if route=='/api/cut/list' and not post:
            docs=[load(f,{}) for f in (store.root/'data/cut').glob('*.json')]
            return h.json({'projects':[{'id':d['id'],'name':d['name'],'count':len(d['selected'])}
                          for d in sorted(docs,key=lambda d:-d['at']) if d['selected'] and store.project(d['id'])]})
        p=store.project(query.get('id',[''])[0])
        if not p:
            return h.json({'error':'未找到看片项目'},404)
        with LOCK:
            path,data=state(store,p)
            if post and (body['version']!=data['version'] or body['revision']!=data['revision']):
                return h.json({'error':'素材或选择有更新，请刷新后再操作'},409)
            if route=='/api/cut/approve' and post:
                # An OK applies to the entire registered cut. Reject partial requests
                # from older tabs rather than treating one shot as full approval.
                if type(body.get('ok'))!=bool or body.get('scope')!='whole' or 'indexes' in body:
                    raise ValueError('请刷新看片台，使用整片 OK 导入全部段落')
                data['selected']=list(range(len(data['rows']))) if body['ok'] else []
                data['complete']=body['ok']
                materialize(data)
                data['revision']+=1
                data['stale']=False
                path.parent.mkdir(exist_ok=True)
                tmp=path.with_suffix('.tmp')
                tmp.write_text(json.dumps({k:data[k] for k in ('id','name','selected','version','revision')}|{'at':time.time()},ensure_ascii=False),encoding='utf-8')
                os.replace(tmp,path)
                return h.json(data)
            if route=='/api/cut/state' and not post:
                return h.json(data)
            clips=materialize(data)
            if route=='/api/cut/timeline' and not post:
                return h.json(dict(data,clips=clips,fps=project_fps(tag(Path(clips[0]['file']))) if clips else 30))
            if route=='/api/cut/media' and not post:
                c=next((c for c in clips if c['i']==int(query['i'][0])),None)
                if not c or query.get('v',[''])[0]!=data['version']:
                    return h.json({'error':'片段已更新'},409)
                source_path=Path(c['file'])
            elif route=='/api/cut/draft' and post:
                edited=apply_edits(clips,body['edits']) if 'edits' in body else clips
                check_titles(edited,body['titles'])
                return h.json(make_draft(p['name'],edited,body['titles'],project=clips[0] if clips else None))
            else:
                return h.json({'error':'入口无效'},404)
        return h.file(source_path,ranged=True)
    except (KeyError,TypeError,IndexError,ValueError) as err:
        return h.json({'error':str(err)},400)
    except Exception as err:
        return h.json({'error':'素材读取或草稿写入失败：'+str(err)[:180]},500)

