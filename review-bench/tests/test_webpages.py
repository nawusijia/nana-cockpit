import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Store, ThreadingHTTPServer, make_handler


class WebpageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(Store(self.root, seed=False)))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.base = f'http://127.0.0.1:{self.server.server_port}'
        self.info = dict(title='小样', author='Agent-A', focus='看开头')

    def api(self, path, data=None):
        body = None if data is None else json.dumps(data).encode()
        with urlopen(Request(self.base + path, data=body, headers={'Content-Type': 'application/json'})) as r:
            return json.load(r)

    def test_versions_and_replies(self):
        data = dict(self.info, url='http://localhost:8080/test?q=1#scene')
        a, b = [self.api('/api/webpages', data) for _ in range(2)]
        self.assertNotEqual(a['id'], b['id'])
        self.assertEqual([a['version'], b['version']], ['v1', 'v2'])
        self.assertEqual(b['previewUrl'], data['url'])
        notes = '/api/webpage/' + a['id'] + '/notes'
        doc = self.api(notes, dict(id='first', note='慢一点'))
        doc['items'][0]['reply'] = '已改'
        doc['version'] += 1
        Path(a['notesPath']).write_text(json.dumps(doc), encoding='utf-8')
        self.api(notes, dict(id='second', note='喜欢'))
        self.api(notes, dict(id='first', note='再慢一点', previous='慢一点', reply='覆盖'))
        self.assertEqual(self.api(notes)['items'][0]['reply'], '已改')
        with self.assertRaises(HTTPError) as conflict:
            self.api(notes, dict(id='first', note='过时'))
        self.assertEqual(conflict.exception.code, 409)
        rows = self.api('/api/webpages')['webpages']
        self.assertEqual([r['noteCount'] for r in rows], [2, 0])

    def test_shot_on_existing_and_empty_notes(self):
        row = self.api('/api/webpages', dict(self.info, url='http://localhost:8000/'))
        base = '/api/webpage/' + row['id']
        doc = self.api(base + '/notes', dict(id='first', note='地板闪烁'))
        doc['items'][0]['reply'] = '看到了'
        Path(row['notesPath']).write_text(json.dumps(doc), encoding='utf-8')
        data = dict(id='first', image='data:image/jpeg;base64,/9j/2f/Z', place='主卧')
        shots = self.api(base + '/shots', data)
        self.assertEqual(self.api(base + '/shots', data), shots)
        self.assertEqual(len(shots), 1)
        with urlopen(self.base + base + '/shots/' + shots[0]['key'] + '.jpg') as res:
            self.assertEqual(res.read(), Path(shots[0]['framePath']).read_bytes())
        self.api(base + '/shots', dict(data, id='second'))
        doc = self.api(base + '/notes', dict(id='first', note='地板偶尔闪烁', previous='地板闪烁'))
        self.assertEqual(doc['items'][0]['reply'], '看到了')
        self.assertEqual(doc['items'][0]['shots'], shots)
        self.assertEqual(doc['items'][1]['note'], '')
        self.assertEqual(self.api('/api/webpages')['webpages'][0]['noteCount'], 2)
        for invalid in (dict(data, image='data:image/jpeg;base64,AAAA'), dict(data,id='../oops')):
            with self.assertRaises(HTTPError) as error:
                self.api(base + '/shots', invalid)
            self.assertEqual(error.exception.code, 400)

    def test_html_and_assets(self):
        folder = self.root / '作品'
        folder.mkdir()
        page = folder / '小样 #1.html'
        page.write_bytes(b'<h1>OK</h1>')
        (folder / 'app.js').write_bytes(b'run()')
        (self.root / 'private.js').write_bytes(b'private')
        row = self.api('/api/webpages', dict(self.info, htmlPath=str(page), version='初稿'))
        url = urlsplit(row['previewUrl'])
        def preview(path):
            with urlopen(Request(self.base + path, headers={'Host': url.netloc})) as r:
                return r.read()
        self.assertEqual(preview(url.path), page.read_bytes())
        self.assertIn(b'__review_capture.js', preview(url.path+'?reviewCapture=1'))
        self.assertEqual(page.read_bytes(), b'<h1>OK</h1>')
        self.assertEqual(preview('/app.js'), b'run()')
        for path in ('/%2e%2e/private.js', '/api/webpages', '/api/projects'):
            with self.assertRaises(HTTPError) as blocked:
                preview(path)
            self.assertEqual(blocked.exception.code, 404)

    def test_local_only(self):
        for url in ('https://example.org', 'http://localhost@example.org', 'file:///tmp/demo.html', 'javascript:alert(1)'):
            with self.assertRaises(HTTPError) as invalid:
                self.api('/api/webpages', dict(self.info, url=url))
            self.assertEqual(invalid.exception.code, 400)
        self.assertEqual(self.api('/api/webpages')['webpages'], [])
