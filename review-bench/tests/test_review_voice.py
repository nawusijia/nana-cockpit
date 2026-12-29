import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Store, make_handler, ThreadingHTTPServer
import review_voice


class ReviewVoiceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Store(Path(temp.name), seed=False)
        s = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.store))
        self.url = f'http://127.0.0.1:{s.server_port}'
        th = threading.Thread(target=s.serve_forever, args=(0.03,), daemon=True)
        th.start()
        self.addCleanup(s.server_close)
        self.addCleanup(s.shutdown)

    def request(self, size=32000, origin=None, mime='application/x-review-pcm'):
        req = Request(self.url+'/api/review-voice', bytes(size),
                      headers={'Origin':origin or self.url,'Content-Type':mime})
        try:
            with urlopen(req, timeout=5) as r:
                return r.status, json.load(r)
        except HTTPError as e:
            return e.code, json.load(e)

    def test_transcription_never_creates_notes(self):
        with patch.object(review_voice, 'recognize', return_value='调亮一点'):
            self.assertEqual(self.request(), (200, {'text':'调亮一点'}))
        self.assertEqual(self.store.projects, [])

    def test_only_local_pcm(self):
        with patch.object(review_voice, 'recognize') as model:
            self.assertEqual(self.request(origin='https://example.org')[0], 403)
            self.assertEqual(self.request(mime='text/plain')[0], 403)
            self.assertEqual(self.request(size=1)[0], 400)
            self.assertEqual(self.request(size=32001)[0], 400)
            model.assert_not_called()

    def test_releases_lock_after_error(self):
        with patch.object(review_voice, 'recognize', side_effect=[OSError(), '']):
            self.assertEqual(self.request()[0], 503)
            self.assertEqual(self.request(), (200, {'text':''}))


if __name__ == '__main__':
    unittest.main()
