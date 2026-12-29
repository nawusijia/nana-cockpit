import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Store, make_handler, ThreadingHTTPServer, parse_range

class TimelineTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.root=Path(self.temp.name)
        self.video=self.root/'video.mp4'; self.video.write_bytes(b'0123456789')
        self.store=Store(self.root,seed=False)
        self.project={'id':'test','name':'测试.mp4','videoPath':str(self.video),'notesPath':str(self.root/'notes.json')}
        self.store.projects=[self.project]
        self.server=ThreadingHTTPServer(('127.0.0.1',0),make_handler(self.store))
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True); self.thread.start()
        self.url=f'http://127.0.0.1:{self.server.server_port}'

    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.thread.join();self.temp.cleanup()

    def save(self, body):
        return json.load(urlopen(Request(self.url+'/api/project/test/notes',data=json.dumps(body).encode(),headers={'Content-Type':'application/json'})))

    def test_seek_ranges(self):
        for header,expected in [('bytes=3-6',b'3456'),('bytes=8-',b'89'),('bytes=-3',b'789')]:
            r=urlopen(Request(self.url+'/api/project/test/video',headers={'Range':header}))
            self.assertEqual(r.status,206);self.assertEqual(r.read(),expected)
        with self.assertRaises(HTTPError) as e:urlopen(Request(self.url+'/api/project/test/video',headers={'Range':'bytes=20-'}))
        self.assertEqual(e.exception.code,416)

    def test_save_reload_edit_delete_and_conflict(self):
        doc=self.save({'version':0,'time':12.345,'text':'护盾应该挡在镜头前'})
        self.assertEqual(doc['notes'][0]['timecode'],'00:12.345')
        ident=doc['notes'][0]['id']
        reloaded=json.load(urlopen(self.url+'/api/project/test/notes'))
        self.assertEqual(reloaded,doc)
        edited=self.save({'version':1,'id':ident,'time':12.345,'text':'只有一个知微'})
        self.assertEqual(edited['notes'][0]['text'],'只有一个知微')
        with self.assertRaises(HTTPError) as e:self.save({'version':1,'time':5,'text':'旧页面不得覆盖'})
        self.assertEqual(e.exception.code,409)
        deleted=self.save({'version':2,'action':'delete','id':ident})
        self.assertEqual(deleted['notes'],[])
        self.assertEqual(len((self.root/'notes.history.jsonl').read_text(encoding='utf8').splitlines()),3)

    def test_order_export_and_validation(self):
        self.save({'version':0,'time':30,'text':'后面'})
        doc=self.save({'version':1,'time':2.5,'text':'前面'})
        self.assertEqual([n['time'] for n in doc['notes']],[2.5,30])
        md=urlopen(self.url+'/api/project/test/export?format=md').read().decode('utf8')
        self.assertLess(md.index('前面'),md.index('后面'))
        with self.assertRaises(HTTPError):self.save({'version':2,'time':-1,'text':'坏时间'})
        with self.assertRaises(HTTPError):self.save({'version':2,'time':1,'text':' '})

    def test_new_video_is_reusable_and_copied_without_conversion(self):
        from urllib.parse import quote
        content = b'original-video-bytes'
        result=json.load(urlopen(Request(self.url+'/api/upload',data=content,headers={'X-File-Name':quote('新的视频.mp4')})))
        p=self.store.project(result['id'])
        self.assertEqual(Path(p['videoPath']).read_bytes(),content)
        self.assertEqual(result['name'],'新的视频.mp4')
        loaded=Store(self.root,seed=False)
        self.assertEqual(loaded.project(result['id'])['videoPath'],p['videoPath'])
        self.assertEqual(json.load(urlopen(self.url+'/api/project/'+result['id']+'/notes'))['notes'],[])

    def test_segments_sidecar_is_optional(self):
        self.assertEqual(json.load(urlopen(self.url+'/api/project/test/segments')),{'segments':[]})
        seg={'segments':[{'start':0,'end':3.5,'title':'秦彻篇 · 12','prompt':'0–3秒：特写'}]}
        (self.root/'段落.json').write_text(json.dumps(seg,ensure_ascii=False),encoding='utf-8')
        self.assertEqual(json.load(urlopen(self.url+'/api/project/test/segments')),seg)

    def test_script_review_notes(self):
        md=self.root/'剧本-v1.md'; md.write_text('# 测试剧本\n\n## 第1场\n\n【画面】\n\n一段文字。\n',encoding='utf-8')
        post=lambda path,body: json.load(urlopen(Request(self.url+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'})))
        s=post('/api/scripts',{'mdPath':str(md),'version':'v1'})
        self.assertTrue(s['available']); self.assertEqual(post('/api/scripts',{'mdPath':str(md)})['id'],s['id'])
        self.assertIn('测试剧本',urlopen(self.url+'/api/script/'+s['id']+'/text').read().decode('utf-8'))
        item={'id':'m1','s':[2,0],'e':[2,4],'quote':'一段文字','color':'p','note':'删掉','reply':'页面不能改回复','t':1}
        doc=post('/api/script/'+s['id']+'/notes',{'version':0,'items':[item]})
        self.assertEqual((doc['version'],doc['items'][0]['reply']),(1,''))
        path=Path(self.store.script(s['id'])['notesPath']); raw=json.loads(path.read_text(encoding='utf-8'))
        raw['items'][0]['reply']='AI 助手：好'; raw['version']=2; path.write_text(json.dumps(raw,ensure_ascii=False),encoding='utf-8')
        with self.assertRaises(HTTPError) as stale: post('/api/script/'+s['id']+'/notes',{'version':1,'items':[item]})
        self.assertEqual(stale.exception.code,409)
        doc=post('/api/script/'+s['id']+'/notes',{'version':2,'items':[dict(item,note='改成删一半')]})
        self.assertEqual((doc['items'][0]['note'],doc['items'][0]['reply']),('改成删一半','AI 助手：好'))
        self.assertIn('AI 回复：AI 助手：好',urlopen(self.url+'/api/script/'+s['id']+'/export').read().decode('utf-8'))

    def test_gallery_review(self):
        def post(path,body):
            return json.load(urlopen(Request(self.url+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'})))
        folder=self.root/'候选'; (folder/'scene-01').mkdir(parents=True)
        a=folder/'scene-01'/'a.png'; a.write_bytes(b'\x89PNG fake'); (folder/'scene-01'/'说明.txt').write_text('x',encoding='utf-8')
        old=self.root/'旧图.png'; old.write_bytes(b'\x89PNG old')
        # 自动扫：子文件夹各成一组，非图片不算
        g=post('/api/galleries',{'folder':str(folder)})
        full=json.load(urlopen(self.url+'/api/gallery/'+g['id']))
        self.assertEqual([(s['title'],len(s['images'])) for s in full['sections']],[('scene-01',1)])
        self.assertTrue(g['notesPath'].endswith('看图批注\\候选-批注.json') or g['notesPath'].endswith('看图批注/候选-批注.json'))
        # 明确列出：旧图放第一格
        g=post('/api/galleries',{'id':'mj','title':'MJ','folder':str(folder),'sections':[{'title':'教室','images':[{'path':str(old),'label':'旧图'},str(a)]}]})
        full=json.load(urlopen(self.url+'/api/gallery/mj'))
        self.assertEqual([i['label'] for i in full['sections'][0]['images']],['旧图','2'])
        from urllib.parse import quote
        self.assertEqual(urlopen(self.url+'/api/gallery/mj/img?p='+quote(str(old))).read(),b'\x89PNG old')
        with self.assertRaises(HTTPError) as e: urlopen(self.url+'/api/gallery/mj/img?p='+quote(str(self.video)))
        self.assertEqual(e.exception.code,404)
        doc=post('/api/gallery/mj/notes',{'version':0,'items':{str(a):{'pick':True,'note':'灯光好','marks':[[0.1,0.2,0.5,1.7]]},'/outside-gallery.png':{'note':'x'}}})
        self.assertEqual(list(doc['items']),[str(a)]); self.assertEqual(doc['items'][str(a)]['marks'],[[0.1,0.2,0.5,1.0]])
        # AI 回复不被页面覆盖
        path=Path(g['notesPath']); d=json.loads(path.read_text(encoding='utf-8')); d['items'][str(a)]['reply']='收到'; d['version']+=1; path.write_text(json.dumps(d,ensure_ascii=False),encoding='utf-8')
        with self.assertRaises(HTTPError) as e: post('/api/gallery/mj/notes',{'version':1,'items':{}})
        self.assertEqual(e.exception.code,409)
        doc=post('/api/gallery/mj/notes',{'version':2,'items':{str(a):{'pick':True,'note':'灯光好，再暗一点'}}})
        self.assertEqual(doc['items'][str(a)]['reply'],'收到')
        md=urlopen(self.url+'/api/gallery/mj/export').read().decode('utf-8')
        self.assertIn('**2** ⭐选这张：灯光好，再暗一点',md); self.assertIn('AI 回复：收到',md)
        self.assertEqual(json.load(urlopen(self.url+'/api/galleries'))['galleries'][-1]['pickCount'],1)

if __name__=='__main__': unittest.main()
