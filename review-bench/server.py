"""Local, reusable video timecode annotator. Run: python server.py"""
import argparse
import cut_bridge
import base64
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse, parse_qs, quote

ROOT = Path(__file__).resolve().parent
LOCK = threading.RLock()

def read_json(path, default):
    return json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else default

def atomic_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    os.replace(tmp, path)

def empty_notes(project):
    return {'schemaVersion': 1, 'tool': '时间线批注工具', 'projectId': project['id'],
            'video': {'name': project['name'], 'path': project['videoPath']}, 'version': 0, 'notes': []}

def timecode(seconds):
    millis = round(seconds * 1000)
    return f'{millis // 60000:02d}:{millis // 1000 % 60:02d}.{millis % 1000:03d}'

def parse_range(header, size):
    if not header:
        return 0, size - 1, False
    match = re.fullmatch(r'bytes=(\d*)-(\d*)', header)
    if not match or not any(match.groups()):
        raise ValueError('Invalid range')
    first, last = match.groups()
    if not first:
        count = int(last)
        if count <= 0: raise ValueError('Invalid range')
        start, end = max(0, size - count), size - 1
    else:
        start, end = int(first), min(int(last) if last else size - 1, size - 1)
    if start >= size or start > end: raise ValueError('Invalid range')
    return start, end, True

def segment_notes_path(p):
    return Path(p['notesPath']).parent / '段落批注.json'

# 12.06 剧本审批台：剧本 .md 用记号笔划段落、旁边写批注。登记在 data/scripts.json。
# 批注 JSON 默认放在剧本旁边的 审阅\剧本批注\<剧本名>-批注.json。
# items 里每条：id、s/e（[段落序号, 段内字数]）、quote、color（y 要改 / p 删掉 / g 喜欢 / b 有疑问）、note、reply、done、t。
# reply 是 AI 助手的回复：直接改批注 JSON（同时把 version 加 1），页面保存时不会覆盖它。
PENS = {'y': '要改', 'p': '删掉', 'g': '喜欢', 'b': '有疑问'}

def empty_script_notes(s):
    return {'schemaVersion': 1, 'tool': '剧本审批台', 'scriptId': s['id'],
            'script': {'title': s['title'], 'version': s.get('version', ''), 'path': s['mdPath']}, 'version': 0, 'items': []}

def clean_item(x, previous):
    if not isinstance(x, dict): raise ValueError('批注格式不正确。')
    ident = str(x.get('id', ''))[:64]
    if not ident: raise ValueError('批注缺少编号。')
    pos = []
    for key in ('s', 'e'):
        v = x.get(key)
        if not (isinstance(v, list) and len(v) == 2): raise ValueError('划线位置不正确。')
        pos.append([max(0, int(v[0])), max(0, int(v[1]))])
    color = x.get('color') if x.get('color') in PENS else 'y'
    return {'id': ident, 's': pos[0], 'e': pos[1], 'quote': str(x.get('quote', ''))[:2000], 'color': color,
            'note': str(x.get('note', ''))[:20000], 'reply': (previous or {}).get('reply', ''),
            'done': bool(x.get('done')), 't': float(x.get('t') or time.time() * 1000)}

# 12.07 看图台（images.html）：一组图（场景图候选、设定图…）排成网格，点开大图可以画红圈、写批注、标“选这张”。
# 登记在 data/galleries.json。scan=True 的图集每次打开都重新扫文件夹（AI 助手后来加的图也能看到）；
# 否则用登记时写死的 sections（可以把别处的旧图放在第一格对比）。
# 批注默认放在 <文件夹的上一层>\审阅\看图批注\<文件夹名>-批注.json，items 以图片完整路径为键：
# {pick: 选这张, note, marks: [[x0,y0,x1,y1]...]（按图片宽高归一化到 0–1）, reply: AI 回复, t}
# reply 同样是 AI 助手直接改 JSON（version 加 1），页面保存时不会覆盖。
IMAGE_EXTS = ('.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp')

def image_files(folder):
    return sorted((f for f in Path(folder).iterdir() if f.is_file() and f.suffix.lower() in IMAGE_EXTS), key=lambda f: (f.stat().st_mtime, f.name))

def scan_sections(folder):
    folder = Path(folder); sections = []
    top = image_files(folder)
    if top: sections.append({'title': folder.name, 'images': [{'path': str(f), 'label': str(i)} for i, f in enumerate(top, 1)]})
    for sub in sorted(d for d in folder.iterdir() if d.is_dir() and not d.name.startswith(('.', '_'))):
        files = image_files(sub)
        if files: sections.append({'title': sub.name, 'images': [{'path': str(f), 'label': str(i)} for i, f in enumerate(files, 1)]})
    return sections

def empty_gallery_notes(g):
    return {'schemaVersion': 1, 'tool': '看图台', 'galleryId': g['id'], 'title': g['title'], 'version': 0, 'items': {}}

def clean_gallery_item(x, previous):
    if not isinstance(x, dict): raise ValueError('批注格式不正确。')
    marks = []
    for m in (x.get('marks') or [])[:30]:
        if isinstance(m, list) and len(m) == 4:
            marks.append([round(min(1.0, max(0.0, float(v))), 4) for v in m])
    prev = previous or {}
    old_by_id = {str(n.get('id', '')): n for n in (prev.get('notes') or []) if isinstance(n, dict) and n.get('id')}
    notes = []
    if isinstance(x.get('notes'), list):
        for n in x['notes'][:100]:
            if not isinstance(n, dict): continue
            txt = str(n.get('text', '')).strip()[:20000]
            if not txt: continue
            nid = re.sub(r'[^0-9A-Za-z_-]', '', str(n.get('id', '')))[:40] or ('n-' + uuid.uuid4().hex[:8])
            old_n = old_by_id.get(nid) or {}
            notes.append({
                'id': nid,
                'text': txt,
                't': float(n.get('t') or old_n.get('t') or time.time() * 1000),
                'reply': str(old_n.get('reply', '')),
                'done': bool(n.get('done', old_n.get('done', False))),
            })
        note_str = '\n\n'.join(n['text'] for n in notes)[:20000]
    else:
        note_str = str(x.get('note', ''))[:20000]
        if note_str.strip():
            notes = [{'id': 'legacy-1', 'text': note_str.strip(), 't': float(x.get('t') or time.time() * 1000), 'reply': str(prev.get('reply', '')), 'done': False}]
    return {'pick': bool(x.get('pick')), 'note': note_str, 'notes': notes, 'marks': marks,
            'reply': str(prev.get('reply', '')), 't': float(x.get('t') or time.time() * 1000)}

class Store:
    def __init__(self, root=ROOT, seed=True):
        self.root = Path(root)
        self.registry = self.root / 'data/projects.json'
        self.projects = read_json(self.registry, {'projects': []})['projects']

    def save_registry(self):
        atomic_json(self.registry, {'projects': self.projects})

    # 网页按登记顺序追加。即使作品地址不变，每次也有自己的提醒和批注。
    def webpages(self):
        return read_json(self.root / 'data/webpages.json', {'webpages': []})['webpages']

    def webpage(self, ident):
        return next((w for w in self.webpages() if w['id'] == ident), None)

    def web_notes(self, w):
        return read_json(Path(w['notesPath']), {'webpageId': w['id'], 'version': 0, 'items': []})

    def web_public(self, w, port):
        entry = w['htmlPath']
        url = w['url'] or f"http://{w['id']}.localhost:{port}/" + quote(Path(entry).name)
        return {**w, 'previewUrl': url, 'available': not entry or Path(entry).is_file(),
                'noteCount': sum(bool(n['note'].strip() or n.get('shots')) for n in self.web_notes(w)['items'])}

    def add_webpage(self, body):
        if not isinstance(body, dict): raise ValueError('请填写网页资料。')
        fields = ('title', 'author', 'focus', 'url', 'htmlPath', 'version')
        if any(not isinstance(body.get(k, ''), str) for k in fields):
            raise ValueError('网页资料请用文字填写。')
        w = {k: body.get(k, '').strip() for k in fields}
        if not all(w[k] for k in ('title', 'author', 'focus')):
            raise ValueError('请填上网页名称、作者和想让审核人看什么。')
        if bool(w['url']) == bool(w['htmlPath']):
            raise ValueError('本机地址和 HTML 文件路径请只填一个。')
        if w['url']:
            u = urlparse(w['url'])
            if (u.scheme not in ('http', 'https') or not re.fullmatch(
                    r'(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?', u.netloc, re.I) or u.port == 0):
                raise ValueError('请使用本机地址，例如 http://127.0.0.1:8080/。')
        else:
            path = Path(w['htmlPath'])
            if (not path.is_absolute() or path.drive.startswith('\\') or
                    path.suffix.lower() not in ('.html', '.htm') or not path.is_file()):
                raise ValueError('请填写本机已有的 HTML 文件完整路径。')
            path = path.resolve()
            if path.drive.startswith('\\') or path.suffix.lower() not in ('.html', '.htm'):
                raise ValueError('请选择本机 HTML 文件。')
            w['htmlPath'] = str(path)
        with LOCK:
            rows = self.webpages()
            versions = {r['version'] for r in rows if r['title'] == w['title']}
            base = w['version'] or 'v' + str(len(versions) + 1)
            w['version'] = base
            n = 1
            while w['version'] in versions:
                n += 1
                w['version'] = f'{base} ({n})'
            ident = 'web-' + uuid.uuid4().hex
            w.update(id=ident, date=time.strftime('%Y-%m-%d'), createdAt=time.time(),
                     notesPath=str(self.root / 'data/webpages' / (ident + '.json')))
            atomic_json(self.root / 'data/webpages.json', {'webpages': rows + [w]})
            return w

    def web_shot_path(self, w, key):
        return Path(w['notesPath']).with_suffix('') / (key + '.jpg')

    def add_web_shot(self, w, body):
        # 单独追加，避免截图上传期间覆盖文字或回复。按内容去重，断线可重试。
        if (not isinstance(body, dict) or not isinstance(body.get('id'), str)
                or not re.fullmatch('[a-zA-Z0-9_-]{1,64}', body['id'])
                or not isinstance(body.get('image'), str)
                or not body['image'].startswith('data:image/jpeg;base64,')):
            raise ValueError('截图格式不正确。')
        raw = base64.b64decode(body['image'].split(',', 1)[1], validate=True)
        if not raw.startswith(b'\xff\xd8\xff') or not raw.endswith(b'\xff\xd9'):
            raise ValueError('截图不完整。')
        key = hashlib.sha256(raw).hexdigest()
        path = self.web_shot_path(w, key)
        with LOCK:
            doc = self.web_notes(w)
            item = next((n for n in doc['items'] if n['id'] == body['id']), None)
            if item is None:
                item = {'id': body['id'], 'note': '', 'reply': ''}
                doc['items'].append(item)
            shots = item.setdefault('shots', [])
            if not path.is_file():
                path.parent.mkdir(parents=True, exist_ok=True)
                temp = path.with_suffix('.tmp')
                temp.write_bytes(raw)
                os.replace(temp, path)
            if not any(s['key'] == key for s in shots):
                item['t'] = time.time() * 1000
                shots.append(dict(key=key, framePath=str(path), t=item['t'],
                                  place=str(body.get('place', ''))[:100]))
                doc['version'] += 1
                atomic_json(Path(w['notesPath']), doc)
            return shots

    def save_web_note(self, w, body):
        # 只改这一条的正文。AI 助手回信或另一个窗口新增批注时仍能保存。
        if (not isinstance(body, dict) or not isinstance(body.get('note'), str)
                or not isinstance(body.get('id'), str)
                or not re.fullmatch('[a-zA-Z0-9_-]{1,64}', body['id'])):
            raise ValueError('批注格式不正确。')
        with LOCK:
            doc = self.web_notes(w)
            item = next((n for n in doc['items'] if n['id'] == body['id']), None)
            if item is None:
                item = {'id': body['id'], 'note': '', 'reply': ''}
                doc['items'].append(item)
            if item['note'] not in (body.get('previous', ''), body['note']):
                raise RuntimeError('另一窗口改过这条批注，请复制文字后刷新核对。')
            item.update(note=body['note'], t=time.time() * 1000)
            doc['version'] += 1
            atomic_json(Path(w['notesPath']), doc)
            return doc

    # —— 剧本审批台 ——
    def scripts(self):
        return read_json(self.root / 'data/scripts.json', {'scripts': []})['scripts']

    def script(self, ident):
        return next((s for s in self.scripts() if s['id'] == ident), None)

    def script_public(self, s):
        doc = read_json(Path(s['notesPath']), empty_script_notes(s))
        return {'id': s['id'], 'title': s['title'], 'version': s.get('version', ''), 'date': s.get('date', ''),
                'mdPath': s['mdPath'], 'notesPath': s['notesPath'], 'available': Path(s['mdPath']).is_file(),
                'openCount': sum(1 for i in doc['items'] if not i.get('done'))}

    def add_script(self, body):
        md = Path(str(body.get('mdPath', '')).strip().strip('"'))
        if md.suffix.lower() not in ('.md', '.txt') or not md.is_file(): raise ValueError('找不到这个剧本文件（要 .md 或 .txt 的完整路径）。')
        with LOCK:
            scripts = self.scripts()
            same = next((s for s in scripts if Path(s['mdPath']).resolve() == md.resolve()), None)
            if same: return same
            ident = re.sub(r'[^0-9A-Za-z-]', '', str(body.get('id', ''))) or 'script-' + hashlib.md5(str(md).encode('utf-8')).hexdigest()[:10]
            if any(s['id'] == ident for s in scripts): ident += '-' + uuid.uuid4().hex[:4]
            s = {'id': ident, 'title': str(body.get('title') or md.stem)[:80], 'version': str(body.get('version', ''))[:20],
                 'date': time.strftime('%Y-%m-%d'), 'mdPath': str(md),
                 'notesPath': str(md.parent / '审阅' / '剧本批注' / (md.stem + '-批注.json')), 'createdAt': time.time()}
            atomic_json(self.root / 'data/scripts.json', {'scripts': scripts + [s]})
            return s

    def save_script_notes(self, s, body):
        path = Path(s['notesPath'])
        with LOCK:
            doc = read_json(path, empty_script_notes(s))
            if body.get('version') != doc['version']:
                raise RuntimeError('批注已在别处更新（可能是 AI 助手回复了），页面会自动合并后再存。')
            items = body.get('items')
            if not isinstance(items, list) or len(items) > 2000: raise ValueError('批注格式不正确。')
            old = {i['id']: i for i in doc['items']}
            if path.exists():
                with path.with_suffix('.history.jsonl').open('a', encoding='utf-8') as log:
                    log.write(json.dumps(doc, ensure_ascii=False) + '\n')
            doc['items'] = [clean_item(x, old.get(str(x.get('id', '')))) for x in items]
            doc['version'] += 1
            doc['updatedAt'] = time.time()
            atomic_json(path, doc)
            return doc

    def script_markdown(self, s):
        doc = read_json(Path(s['notesPath']), empty_script_notes(s))
        items = sorted(doc['items'], key=lambda i: (i['s'][0], i['s'][1]))
        parts = [f"# {s['title']} {s.get('version', '')} · 剧本批注\n"]
        for n, i in enumerate(items, 1):
            parts.append(f"## {n}. {PENS.get(i['color'], '')}{'（已解决）' if i.get('done') else ''}\n\n> {i['quote']}\n\n{i['note'] or '（没写字）'}\n" + (f"\nAI 回复：{i['reply']}\n" if i.get('reply') else ''))
        return '\n'.join(parts).encode('utf-8')

    # —— 看图台 ——
    def galleries(self):
        return read_json(self.root / 'data/galleries.json', {'galleries': []})['galleries']

    def gallery(self, ident):
        return next((g for g in self.galleries() if g['id'] == ident), None)

    def gallery_sections(self, g):
        if g.get('scan'):
            try: return scan_sections(g['folder'])
            except OSError: return []
        return g.get('sections', [])

    def gallery_paths(self, g):
        return {im['path'] for s in self.gallery_sections(g) for im in s['images']}

    def gallery_public(self, g, full=False):
        doc = read_json(Path(g['notesPath']), empty_gallery_notes(g))
        secs = self.gallery_sections(g)
        out = {'id': g['id'], 'title': g['title'], 'date': g.get('date', ''), 'folder': g.get('folder', ''), 'notesPath': g['notesPath'],
               'imageCount': sum(len(s['images']) for s in secs),
               'noteCount': sum(1 for i in doc['items'].values() if i.get('note') or i.get('notes') or i.get('marks')),
               'pickCount': sum(1 for i in doc['items'].values() if i.get('pick'))}
        if full: out['sections'] = [{'title': s['title'], 'note': s.get('note', ''), 'images': [{**im, 'exists': Path(im['path']).is_file(), 'v': (int(Path(im['path']).stat().st_mtime) if Path(im['path']).is_file() else 0)} for im in s['images']]} for s in secs]
        return out

    def add_gallery(self, body):
        folder = Path(str(body.get('folder', '')).strip().strip('"'))
        if not folder.is_dir(): raise ValueError('找不到这个文件夹（要完整路径）。')
        sections = body.get('sections')
        if sections is not None:
            if not isinstance(sections, list) or not sections: raise ValueError('图集格式不正确。')
            clean = []
            for s in sections[:100]:
                imgs = []
                for n, im in enumerate(s.get('images', [])[:500], 1):
                    im = im if isinstance(im, dict) else {'path': im}
                    p = Path(str(im.get('path', '')))
                    if p.suffix.lower() not in IMAGE_EXTS or not p.is_file(): raise ValueError('找不到图片：' + str(p))
                    imgs.append({'path': str(p), 'label': str(im.get('label') or n)[:20]})
                clean.append({'title': str(s.get('title', ''))[:80], 'note': str(s.get('note', ''))[:400], 'images': imgs})
        elif not scan_sections(folder): raise ValueError('这个文件夹里没有图片。')
        with LOCK:
            gals = self.galleries()
            ident = re.sub(r'[^0-9A-Za-z-]', '', str(body.get('id', ''))) or 'gallery-' + hashlib.md5((str(folder) + str(time.time())).encode('utf-8')).hexdigest()[:10]
            gals = [x for x in gals if x['id'] != ident]
            g = {'id': ident, 'title': str(body.get('title') or folder.name)[:80], 'date': time.strftime('%Y-%m-%d'), 'folder': str(folder),
                 'notesPath': str(body.get('notesPath') or folder.parent / '审阅' / '看图批注' / (folder.name + '-批注.json')), 'createdAt': time.time()}
            if sections is None: g['scan'] = True
            else: g['sections'] = clean
            atomic_json(self.root / 'data/galleries.json', {'galleries': gals + [g]})
            return g

    def save_gallery_notes(self, g, body):
        path = Path(g['notesPath'])
        with LOCK:
            doc = read_json(path, empty_gallery_notes(g))
            if body.get('version') != doc['version']:
                raise RuntimeError('批注已在别处更新（可能是 AI 助手回复了），页面会自动合并后再存。')
            items = body.get('items')
            if not isinstance(items, dict) or len(items) > 5000: raise ValueError('批注格式不正确。')
            known = self.gallery_paths(g) | set(doc['items'])
            if path.exists():
                with path.with_suffix('.history.jsonl').open('a', encoding='utf-8') as log:
                    log.write(json.dumps(doc, ensure_ascii=False) + '\n')
            doc['items'] = {k: clean_gallery_item(v, doc['items'].get(k)) for k, v in items.items() if k in known}
            doc['version'] += 1
            doc['updatedAt'] = time.time()
            atomic_json(path, doc)
            return doc

    def gallery_markdown(self, g):
        doc = read_json(Path(g['notesPath']), empty_gallery_notes(g))
        parts = [f"# {g['title']} · 看图批注\n"]
        for s in self.gallery_sections(g):
            rows = []
            for im in s['images']:
                it = doc['items'].get(im['path'])
                if not it or not (it.get('pick') or it.get('note') or it.get('notes') or it.get('marks') or it.get('reply')): continue
                if isinstance(it.get('notes'), list) and len(it['notes']) > 1:
                    note_body = '\n'.join(f"  - [{time.strftime('%m-%d %H:%M', time.localtime(n.get('t', 0)/1000))}] {n.get('text', '')}" + (f"（回复：{n['reply']}）" if n.get('reply') else '') for n in it['notes'])
                    rows.append(f"- **{im['label']}**{' ⭐选这张' if it.get('pick') else ''}" + (f"（画了 {len(it['marks'])} 个红圈）" if it.get('marks') else '') + f"\n  `{im['path']}`\n{note_body}"
                                + (f"\n  AI 回复：{it['reply']}" if it.get('reply') else ''))
                else:
                    rows.append(f"- **{im['label']}**{' ⭐选这张' if it.get('pick') else ''}：{it.get('note') or '（没写字）'}"
                                + (f"（画了 {len(it['marks'])} 个红圈）" if it.get('marks') else '') + f"\n  `{im['path']}`"
                                + (f"\n  AI 回复：{it['reply']}" if it.get('reply') else ''))
            if rows: parts.append(f"## {s['title']}\n\n" + '\n'.join(rows) + '\n')
        return '\n'.join(parts).encode('utf-8')

    def thumb(self, path):
        # 有 Pillow 就缩成 720 宽的 jpg 缓存（网格用），没有就直接给原图
        try:
            from PIL import Image
        except ImportError:
            return path
        st = path.stat()
        out = self.root / 'data' / '_thumbs' / (hashlib.md5(f'{path}|{st.st_mtime}|{st.st_size}'.encode('utf-8')).hexdigest() + '.jpg')
        if not out.is_file():
            out.parent.mkdir(parents=True, exist_ok=True)
            with Image.open(path) as im:
                im = im.convert('RGB'); im.thumbnail((720, 720))
                tmp = out.with_name(out.name + '.tmp.jpg'); im.save(tmp, 'JPEG', quality=85); os.replace(tmp, out)
        return out

    def project(self, id):
        return next((p for p in self.projects if p['id'] == id), None)

    def public(self, p):
        doc = read_json(Path(p['notesPath']), empty_notes(p))
        return {'id': p['id'], 'name': p['name'], 'notesPath': p['notesPath'],
                'noteCount': len(doc['notes']), 'available': Path(p['videoPath']).is_file()}

    def edit(self, p, body):
        path = Path(p['notesPath'])
        with LOCK:
            doc = read_json(path, empty_notes(p))
            if body.get('version') != doc['version']:
                raise RuntimeError('批注已在其他页面更新，请刷新后再保存。当前草稿仍保留。')
            if body.get('action') == 'delete':
                if not any(n['id'] == body.get('id') for n in doc['notes']): raise ValueError('找不到这条批注。')
                doc['notes'] = [n for n in doc['notes'] if n['id'] != body['id']]
            else:
                text = str(body.get('text', '')).strip()
                at = float(body.get('time', -1))
                if not text or len(text) > 20000 or not 0 <= at < 86400 or not float('-inf') < at < float('inf'):
                    raise ValueError('请输入有效时间和批注。')
                ident = body.get('id') or uuid.uuid4().hex
                previous = next((n for n in doc['notes'] if n['id'] == ident), None)
                if body.get('id') and previous is None: raise ValueError('找不到要编辑的批注。')
                note = {'id': ident, 'time': round(at, 3), 'timecode': timecode(at), 'text': text,
                        'createdAt': previous['createdAt'] if previous else time.time(), 'updatedAt': time.time()}
                frame = body.get('frame', '')
                if frame:
                    if not frame.startswith('data:image/jpeg;base64,') or len(frame) > 1500000: raise ValueError('截图格式不正确。')
                    image = base64.b64decode(frame.split(',', 1)[1], validate=True)
                    if not image.startswith(b'\xff\xd8'): raise ValueError('截图格式不正确。')
                    frame_dir = path.parent / (path.stem + '-画面')
                    frame_dir.mkdir(parents=True, exist_ok=True)
                    frame_path = frame_dir / (ident + '.jpg')
                    frame_path.write_bytes(image)
                    note['framePath'] = str(frame_path)
                elif previous and previous.get('framePath'): note['framePath'] = previous['framePath']
                # 11.23 画面上画的红圈：每个是 [x0,y0,x1,y1]，按画面宽高归一化到 0–1
                marks = body.get('marks')
                if isinstance(marks, list):
                    clean = []
                    for m in marks[:30]:
                        if isinstance(m, list) and len(m) == 4:
                            clean.append([round(min(1.0, max(0.0, float(v))), 4) for v in m])
                    if clean: note['marks'] = clean
                elif previous and previous.get('marks'): note['marks'] = previous['marks']
                doc['notes'] = [n for n in doc['notes'] if n['id'] != ident] + [note]
            # Preserve a recovery log for edits/deletions; the current JSON remains easy to read.
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.with_suffix('.history.jsonl').open('a', encoding='utf-8') as log:
                log.write(json.dumps(read_json(path, empty_notes(p)), ensure_ascii=False) + '\n')
            doc['notes'].sort(key=lambda n: (n['time'], n['createdAt']))
            doc['version'] += 1
            doc['updatedAt'] = time.time()
            atomic_json(path, doc)
            return doc

def make_handler(store):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass

        def json(self, data, status=200):
            content = json.dumps(data, ensure_ascii=False).encode('utf-8')
            self.send_response(status); self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(content))); self.send_header('Cache-Control', 'no-store')
            self.end_headers(); self.wfile.write(content)

        def file(self, path, ranged=False, attachment=False, preview=False):
            if not path.is_file(): return self.json({'error': '文件不存在。'}, 404)
            size = path.stat().st_size
            try: start, end, partial = parse_range(self.headers.get('Range') if ranged else None, size)
            except ValueError:
                self.send_response(416); self.send_header('Content-Range', f'bytes */{size}'); self.send_header('Content-Length', '0'); self.end_headers(); return
            self.send_response(206 if partial else 200)
            if preview:
                self.send_header('Cache-Control', 'no-store')
                self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
            self.send_header('Content-Length', str(max(0, end-start+1)))
            if ranged: self.send_header('Accept-Ranges', 'bytes')
            if partial: self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
            if attachment: self.send_header('Content-Disposition', 'attachment; filename="annotations.json"')
            self.end_headers()
            if self.command == 'HEAD': return
            try:
                with path.open('rb') as f:
                    f.seek(start); remaining = end-start+1
                    while remaining > 0:
                        chunk = f.read(min(256*1024, remaining))
                        if not chunk: break
                        self.wfile.write(chunk); remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError): pass

        def do_HEAD(self): self.do_GET()

        # 每版 HTML 独立来源，能使用浏览器存档，但不能同源访问审批接口。
        def preview_host(self):
            return re.fullmatch(r'(web-[a-f0-9]{32})\.localhost(?::\d+)?', self.headers.get('Host', '').lower())

        def preview_file(self, ident, rel, capture=False):
            w = store.webpage(ident)
            if w and w['htmlPath'] and rel == '__review_capture.js':
                return self.file(store.root/'public/web-preview.js', preview=True)
            assets = ('.css','.js','.mjs','.wasm','.webp','.png','.jpg','.jpeg','.gif','.svg',
                      '.ico','.woff','.woff2','.ttf','.mp3','.wav','.ogg','.mp4','.webm','.glb','.gltf','.bin')
            if w and w['htmlPath'] and not re.search(r'[:\\\x00]', rel) and '..' not in rel.split('/'):
                entry = Path(w['htmlPath'])
                path = (entry.parent / rel).resolve()
                if path.is_relative_to(entry.parent) and (path == entry or path.suffix.lower() in assets):
                    # 只给批注页内嵌的预览加载截图脚本，保留独立窗口及原始文件。
                    if capture and path == entry and path.is_file():
                        content = path.read_bytes() + b'\n<script src="/__review_capture.js"></script>'
                        self.send_response(200)
                        self.send_header('Content-Type', 'text/html; charset=utf-8')
                        self.send_header('Cache-Control', 'no-store')
                        self.send_header('Content-Length', str(len(content)))
                        self.end_headers()
                        if self.command != 'HEAD': self.wfile.write(content)
                        return
                    return self.file(path, ranged=True, preview=True)
            return self.json({'error': '找不到网页文件。'}, 404)

        def do_GET(self):
            url = urlparse(self.path); query = parse_qs(url.query); route = unquote(url.path)
            host = self.preview_host()
            if host: return self.preview_file(host[1], route.lstrip('/'), query.get('reviewCapture') == ['1'])
            shot = re.fullmatch(r'/api/webpage/(web-[a-f0-9]{32})/shots/([a-f0-9]{64})\.jpg', route)
            if shot:
                w = store.webpage(shot[1])
                if not w: return self.json({'error': '找不到网页。'}, 404)
                return self.file(store.web_shot_path(w, shot[2]), preview=True)
            if route.startswith('/api/cut/'): return cut_bridge.handle(self,store,route,query)
            if route == '/api/health': return self.json({'tool': '时间线批注工具', 'version': 1})
            if route == '/api/projects': return self.json({'projects': [store.public(p) for p in store.projects]})
            if route == '/api/webpages':
                return self.json({'webpages': [store.web_public(w, self.server.server_port) for w in store.webpages()]})
            if route.startswith('/api/webpage/') and route.endswith('/notes'):
                w = store.webpage(route.split('/')[3])
                if not w: return self.json({'error': '找不到网页。'}, 404)
                return self.json(store.web_notes(w))
            if route == '/api/scripts': return self.json({'scripts': [store.script_public(s) for s in store.scripts()]})
            if route.startswith('/api/script/'):
                s = store.script(route.split('/')[3])
                if not s: return self.json({'error': '找不到剧本。'}, 404)
                if route.endswith('/text'):
                    path = Path(s['mdPath'])
                    if not path.is_file(): return self.json({'error': '剧本文件不见了。'}, 404)
                    content = path.read_text(encoding='utf-8-sig').encode('utf-8')
                    self.send_response(200); self.send_header('Content-Type', 'text/plain; charset=utf-8'); self.send_header('Cache-Control', 'no-store')
                    self.send_header('Content-Length', str(len(content))); self.end_headers(); self.wfile.write(content); return
                if route.endswith('/notes'): return self.json(read_json(Path(s['notesPath']), empty_script_notes(s)))
                if route.endswith('/export'):
                    content = store.script_markdown(s)
                    self.send_response(200); self.send_header('Content-Type', 'text/markdown; charset=utf-8'); self.send_header('Content-Disposition', 'attachment; filename="script-notes.md"')
                    self.send_header('Content-Length', str(len(content))); self.end_headers(); self.wfile.write(content); return
            if route == '/api/galleries': return self.json({'galleries': [store.gallery_public(g) for g in store.galleries()]})
            if route.startswith('/api/gallery/'):
                g = store.gallery(route.split('/')[3])
                if not g: return self.json({'error': '找不到图集。'}, 404)
                if route.endswith('/notes'): return self.json(read_json(Path(g['notesPath']), empty_gallery_notes(g)))
                if route.endswith('/img'):
                    p = query.get('p', [''])[0]
                    if p not in store.gallery_paths(g): return self.json({'error': '这张图不在图集里。'}, 404)
                    path = Path(p)
                    if query.get('thumb', [''])[0] and path.is_file():
                        try: path = store.thumb(path)
                        except Exception: pass
                    return self.file(path)
                if route.endswith('/export'):
                    content = store.gallery_markdown(g)
                    self.send_response(200); self.send_header('Content-Type', 'text/markdown; charset=utf-8'); self.send_header('Content-Disposition', 'attachment; filename="image-notes.md"')
                    self.send_header('Content-Length', str(len(content))); self.end_headers(); self.wfile.write(content); return
                return self.json(store.gallery_public(g, full=True))
            if route.startswith('/api/project/'):
                ident = route.split('/')[3]; p = store.project(ident)
                if not p: return self.json({'error': '找不到视频。'}, 404)
                if route.endswith('/notes'): return self.json(read_json(Path(p['notesPath']), empty_notes(p)))
                # 可选：视频旁边显示每一段当时用的提示词。批注文件同目录下放 段落.json：
                # {"segments": [{"start": 秒, "end": 秒, "title": "标题", "prompt": "提示词全文"}]}
                if route.endswith('/segments'): return self.json(read_json(Path(p['notesPath']).parent / '段落.json', {'segments': []}))
                # 一段一段看：每段的单独视频（段落.json 里的 video），和按段存的批注（段落批注.json）
                if route.endswith('/segment-video'):
                    segs = read_json(Path(p['notesPath']).parent / '段落.json', {'segments': []})['segments']
                    try: seg = segs[int(query.get('i', ['-1'])[0])]
                    except (ValueError, IndexError): return self.json({'error': '找不到这一段。'}, 404)
                    return self.file(Path(seg.get('video', '')), ranged=True)
                if route.endswith('/segment-notes'):
                    doc = read_json(segment_notes_path(p), {'version': 0, 'items': {}})
                    if query.get('format', [''])[0] == 'md':
                        segs = read_json(Path(p['notesPath']).parent / '段落.json', {'segments': []})['segments']
                        parts = ['# ' + p['name'] + ' · 段落批注\n']
                        for i, s in enumerate(segs):
                            it = doc['items'].get(str(i))
                            if not it or not (it.get('mark') or it.get('notes')): continue
                            mark = {'good': '⭐ 好', 'ok': '一般', 'bad': '不好'}.get(it.get('mark'), '')
                            parts.append(f"## {i+1}. {s['title']}  {mark}\n")
                            parts += [f"- {n.get('shot') or ''} {n.get('timecode','')}：{n['text']}" for n in it.get('notes', [])]
                            parts.append('\n```\n' + s.get('prompt', '') + '\n```\n')
                        content = '\n'.join(parts).encode('utf8')
                        self.send_response(200); self.send_header('Content-Type','text/markdown; charset=utf-8'); self.send_header('Content-Disposition','attachment; filename="segment-notes.md"'); self.send_header('Content-Length',str(len(content))); self.end_headers(); self.wfile.write(content); return
                    return self.json(doc)
                if route.endswith('/video'): return self.file(Path(p['videoPath']), ranged=True)
                if route.endswith('/frame'):
                    note = next((n for n in read_json(Path(p['notesPath']), empty_notes(p))['notes'] if n['id'] == query.get('id', [''])[0]), None)
                    if not note or not note.get('framePath'): return self.json({'error': '暂无截图。'}, 404)
                    return self.file(Path(note['framePath']))
                if route.endswith('/export'):
                    doc = read_json(Path(p['notesPath']), empty_notes(p))
                    if query.get('format', ['json'])[0] == 'md':
                        content = ('# '+p['name']+' · 时间线批注\n\n'+'\n\n'.join('## '+n['timecode']+'\n\n'+n['text']+(f"\n\n（画面上画了 {len(n['marks'])} 个红圈，见截图：{n.get('framePath','')}）" if n.get('marks') else '') for n in doc['notes'])+'\n').encode('utf8')
                        self.send_response(200); self.send_header('Content-Type','text/markdown; charset=utf-8'); self.send_header('Content-Disposition','attachment; filename="annotations.md"'); self.send_header('Content-Length',str(len(content))); self.end_headers(); self.wfile.write(content); return
                    atomic_json(Path(p['notesPath']), doc); return self.file(Path(p['notesPath']), attachment=True)
            public = (store.root/'public'/('index.html' if route=='/' else route.lstrip('/'))).resolve()
            if public.is_relative_to((store.root/'public').resolve()): return self.file(public)
            return self.json({'error': '找不到页面。'}, 404)

        def do_POST(self):
            try:
                if self.preview_host(): return self.json({'error': '作品预览只读。'}, 405)
                route = urlparse(self.path).path
                if route.startswith('/api/cut/'): return cut_bridge.handle(self,store,route,parse_qs(urlparse(self.path).query),True)
                size = int(self.headers.get('Content-Length', 0))
                shot = re.fullmatch(r'/api/webpage/(web-[a-f0-9]{32})/shots', route)
                if shot:
                    if not 0 < size <= 10*1024*1024: return self.json({'error': '截图太大。'}, 400)
                    if self.headers.get_content_type() != 'application/json':
                        return self.json({'error': '需要 JSON。'}, 415)
                    w = store.webpage(shot[1])
                    if not w: return self.json({'error': '找不到网页。'}, 404)
                    return self.json(store.add_web_shot(w, json.loads(self.rfile.read(size))))
                if route == '/api/review-voice':
                    import review_voice
                    return review_voice.handle(self, size)
                if route == '/api/webpages' or (route.startswith('/api/webpage/') and route.endswith('/notes')):
                    if not 0 < size <= 2*1024*1024: return self.json({'error': '资料为空或太长。'}, 400)
                    body = json.loads(self.rfile.read(size))
                    if route == '/api/webpages':
                        return self.json(store.web_public(store.add_webpage(body), self.server.server_port), 201)
                    w = store.webpage(route.split('/')[3])
                    if not w: return self.json({'error': '找不到网页。'}, 404)
                    return self.json(store.save_web_note(w, body))
                if route == '/api/upload':
                    if not 0 < size <= 20*1024**3: return self.json({'error':'视频大小不正确。'},400)
                    name = Path(unquote(self.headers.get('X-File-Name','video.mp4'))).name
                    if Path(name).suffix.lower() not in ['.mp4','.mov','.webm','.m4v']: return self.json({'error':'请选择 MP4、MOV 或 WebM 视频。'},400)
                    ident = uuid.uuid4().hex; folder=store.root/'data'/ident; folder.mkdir(parents=True)
                    video=folder/name
                    with video.open('wb') as f:
                        remaining=size
                        while remaining:
                            block=self.rfile.read(min(1024*1024,remaining))
                            if not block: raise ValueError('视频传输中断，请重新选择。')
                            f.write(block); remaining-=len(block)
                    p={'id':ident,'name':name,'videoPath':str(video),'notesPath':str(folder/'时间线批注.json'),'createdAt':time.time()}
                    with LOCK: store.projects.append(p); store.save_registry()
                    return self.json(store.public(p),201)
                if route == '/api/debug-log':
                    if size > 256*1024: return self.json({'error':'太长。'},400)
                    lines=json.loads(self.rfile.read(size))
                    with (store.root/'data'/'script_debug.log').open('a',encoding='utf-8') as f:
                        for ln in lines[:500]: f.write(time.strftime('%H:%M:%S ')+json.dumps(ln,ensure_ascii=False)+'\n')
                    return self.json({'ok':True})
                if route == '/api/scripts':
                    if size > 64*1024: return self.json({'error':'内容太长。'},400)
                    return self.json(store.script_public(store.add_script(json.loads(self.rfile.read(size)))),201)
                if route == '/api/galleries':
                    if size > 2*1024*1024: return self.json({'error':'内容太长。'},400)
                    return self.json(store.gallery_public(store.add_gallery(json.loads(self.rfile.read(size)))),201)
                if route.startswith('/api/gallery/') and route.endswith('/notes'):
                    g=store.gallery(route.split('/')[3])
                    if not g: return self.json({'error':'找不到图集。'},404)
                    if size > 8*1024*1024: return self.json({'error':'批注太长。'},400)
                    return self.json(store.save_gallery_notes(g,json.loads(self.rfile.read(size))))
                if route.startswith('/api/script/') and route.endswith('/notes'):
                    s=store.script(route.split('/')[3])
                    if not s: return self.json({'error':'找不到剧本。'},404)
                    if size > 8*1024*1024: return self.json({'error':'批注太长。'},400)
                    body=json.loads(self.rfile.read(size))
                    # 排障用：每次保存记一行（时间、页面带来的版本、条数、结果）
                    def trace(result):
                        with (store.root/'data'/'script_notes.log').open('a',encoding='utf-8') as f:
                            f.write(json.dumps({'t':time.strftime('%m-%d %H:%M:%S'),'script':s['id'],'from':body.get('version'),'items':len(body.get('items') or []),'notes':[len(str(i.get('note',''))) for i in (body.get('items') or [])],'result':result},ensure_ascii=False)+'\n')
                    try: doc=store.save_script_notes(s,body)
                    except Exception as e: trace(type(e).__name__+': '+str(e)); raise
                    trace(doc['version']); return self.json(doc)
                if route.startswith('/api/project/') and route.endswith('/segment-notes'):
                    p=store.project(route.split('/')[3])
                    if not p: return self.json({'error':'找不到视频。'},404)
                    if size > 2*1024*1024: return self.json({'error':'批注太长。'},400)
                    body=json.loads(self.rfile.read(size))
                    with LOCK:
                        path=segment_notes_path(p); doc=read_json(path,{'version':0,'items':{}})
                        if body.get('version')!=doc['version']: raise RuntimeError('批注已在其他页面更新，请刷新后再保存。')
                        key=str(int(body['index'])); item=body.get('item') or {}
                        notes=[{'id':str(n.get('id') or uuid.uuid4().hex),'time':round(float(n.get('time',0)),3),'timecode':timecode(float(n.get('time',0))),'shot':str(n.get('shot',''))[:20],'text':str(n.get('text','')).strip()[:20000]} for n in item.get('notes',[]) if str(n.get('text','')).strip()]
                        mark=item.get('mark') if item.get('mark') in ('good','ok','bad') else ''
                        if path.exists():
                            with path.with_suffix('.history.jsonl').open('a',encoding='utf-8') as log: log.write(json.dumps(doc,ensure_ascii=False)+'\n')
                        doc['items'][key]={'mark':mark,'notes':notes,'updatedAt':time.time()}
                        doc['version']+=1; atomic_json(path,doc)
                    return self.json(doc)
                if route.startswith('/api/project/') and route.endswith('/notes'):
                    if size > 2*1024*1024: return self.json({'error':'批注太长。'},400)
                    p=store.project(route.split('/')[3])
                    if not p: return self.json({'error':'找不到视频。'},404)
                    body=json.loads(self.rfile.read(size))
                    return self.json(store.edit(p,body))
                return self.json({'error':'找不到操作。'},404)
            except RuntimeError as e: return self.json({'error':str(e)},409)
            except (ValueError,KeyError,TypeError) as e: return self.json({'error':str(e)},400)
            except Exception: return self.json({'error':'保存失败，草稿仍保留；请检查文件夹是否可写。'},500)
    return Handler

if __name__ == '__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--port',type=int,default=8876); args=parser.parse_args()
    server=ThreadingHTTPServer(('127.0.0.1',args.port),make_handler(Store()))
    print(f'时间线批注工具 http://127.0.0.1:{args.port}',flush=True)
    server.serve_forever()
