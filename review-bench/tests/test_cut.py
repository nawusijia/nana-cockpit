import json,sys,tempfile,unittest,subprocess,shutil,threading
from pathlib import Path
from urllib.request import urlopen,Request
from urllib.error import HTTPError
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import server,cut_bridge as cut

class TestCut(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        (self.root/'data').mkdir()
        self.store=server.Store(self.root,seed=False)
        self.p=dict(id='abc',name='看片测试.mp4',notesPath=str(self.root/'notes.json'),videoPath=str(self.root/'test.mp4'))
        Path(self.p['videoPath']).write_bytes(b'video')
        self.store.projects=[self.p]
        self.rows=[dict(title=str(i),start=i,end=i+1) for i in range(3)]
        self.save()
    def save(self):
        (self.root/'段落.json').write_text(json.dumps({'segments':self.rows}),encoding='utf-8')
    def test_edit_list_is_bounded_by_approval(self):
        clips=[dict(i=7,offset=5000000,duration=1000000,file='original.mp4')]
        good=dict(src=7,offset=5500000,duration=500000)
        for patch in [dict(src=8),dict(offset=0),dict(duration=500001),dict(file='other.mp4'),dict(duration=0)]:
            with self.assertRaises(ValueError):cut.apply_edits(clips,[dict(good,**patch)])
        self.assertEqual(cut.apply_edits(clips,[good,good])[1]['i'],1)
        self.assertEqual(clips[0]['offset'],5000000)

    def test_numbered_not_substituted_or_guessed(self):
        path=self.root/'X_段号版.mp4'
        path.write_bytes(b'test')
        self.p['videoPath']=str(path)
        _,state=cut.state(self.store,self.p)
        self.assertTrue(all(x['issue'] for x in state['rows']))
        self.assertFalse(state['selected'])
    @unittest.skipUnless(shutil.which('ffmpeg'),'requires ffmpeg')
    def test_approve_ranges_stale_and_draft(self):
        subprocess.run(['ffmpeg','-loglevel','error','-y','-f','lavfi','-i','color=navy:size=320x180:rate=30:duration=3','-c:v','libx264',self.p['videoPath']],check=True)
        self.rows[1]['video']=self.p['videoPath']
        self.save()
        s=server.ThreadingHTTPServer(('127.0.0.1',0),server.make_handler(self.store))
        t=threading.Thread(target=s.serve_forever,daemon=True);t.start()
        self.addCleanup(s.server_close);self.addCleanup(s.shutdown)
        url='http://127.0.0.1:'+str(s.server_port)
        def req(route,body=None,origin=url):
            r=Request(url+'/api/cut/'+route+'?id=abc',data=json.dumps(body).encode() if body else None,headers={'Content-Type':'application/json','Origin':origin})
            with urlopen(r) as resp:return json.load(resp)
        st=req('state')
        self.assertEqual(st['selected'],[])
        body=dict(version=st['version'],revision=0,scope='whole',ok=True)
        with self.assertRaises(HTTPError) as ctx:req('approve',body,'https://other')
        self.assertEqual(ctx.exception.code,403)
        with self.assertRaises(HTTPError) as ctx:req('approve',dict(body,indexes=[0]))
        self.assertEqual(ctx.exception.code,400)
        self.assertEqual(req('approve',body)['selected'],[0,1,2])
        with self.assertRaises(HTTPError) as ctx:req('approve',body)
        self.assertEqual(ctx.exception.code,409)
        clips=req('timeline')['clips']
        self.assertEqual([c['offset'] for c in clips],[0,0,2000000])
        self.assertEqual([c['duration'] for c in clips],[1000000,3000000,1000000])
        titles=[dict(i=2,at=100000,length=700000,text='好耶！',style='吐槽',position='上')]
        cut.check_titles(clips,titles)
        with self.assertRaises(ValueError):cut.check_titles(clips,titles*2)
        draft=cut.make_draft('测试',clips,titles,self.root)
        self.assertEqual((draft['duration'],draft['titles']),(5000000,1))
        doc=cut.load(self.root/draft['name']/'draft_content.json',{})
        self.assertIn('好耶',doc['materials']['texts'][0]['content'])
        self.assertTrue(doc['materials']['material_animations'])
        edits=[dict(src=2,offset=2300000,duration=700000),
               dict(src=0,offset=0,duration=250000),dict(src=0,offset=600000,duration=400000)]
        target=cut.apply_edits(clips,edits)
        labels=[dict(titles[0],i=2,at=50000,length=300000)]
        cut.check_titles(target,labels)
        rough=cut.make_draft('粗剪',target,labels,self.root)
        self.assertEqual((rough['count'],rough['duration']),(3,1350000))
        saved=cut.load(self.root/rough['name']/'draft_content.json',{})
        text=next(t for t in saved['tracks'] if t['type']=='text')
        self.assertEqual(text['segments'][0]['target_timerange']['start'],1000000)
        with self.assertRaises(HTTPError) as ctx:
            req('draft',dict(revision=1,version=st['version'],edits=[dict(edits[0],offset=1)],titles=[]))
        self.assertEqual(ctx.exception.code,400)
        body.update(revision=1,ok=False)
        self.assertEqual(req('approve',body)['selected'],[])
        body.update(revision=2,ok=True)
        req('approve',body)
        self.assertTrue(req('timeline')['complete'])
        self.rows[1]['title']='新版';self.save()
        self.assertEqual(req('timeline')['clips'],[])
        self.assertTrue(req('state')['stale'])

