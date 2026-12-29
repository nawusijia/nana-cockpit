"""One short, offline Mandarin dictation at a time. No audio files or note writes."""
import threading

_model = None
_gate = threading.Lock()


def recognize(pcm):
    global _model
    import numpy as np
    samples = np.frombuffer(pcm, dtype='<i2').astype('float32') / 32768
    if np.max(np.abs(samples)) < 0.004:
        return ''
    if _model is None:
        from faster_whisper import WhisperModel
        _model = WhisperModel('small', device='cpu', compute_type='int8',
                              cpu_threads=4, local_files_only=True)
    segments, _ = _model.transcribe(samples, language='zh', beam_size=2,
                                   vad_filter=True, condition_on_previous_text=False,
                                   initial_prompt='请用简体中文记录审片批注。')
    return ''.join(s.text.strip() for s in segments).strip()


def handle(handler, size):
    port = handler.server.server_port
    host = handler.headers.get('Host', '')
    if (host not in (f'127.0.0.1:{port}', f'localhost:{port}') or
            handler.headers.get('Origin') != 'http://' + host or
            handler.headers.get('Content-Type') != 'application/x-review-pcm'):
        return handler.json({'error': '请在本机审片台使用语音批注。'}, 403)
    if not 3200 <= size <= 62 * 32000 or size % 2:
        return handler.json({'error': '请录制一条不超过一分钟的批注。'}, 400)
    if not _gate.acquire(blocking=False):
        return handler.json({'error': '上一段还在转写，稍后再试。'}, 429)
    try:
        handler.connection.settimeout(15)
        pcm = handler.rfile.read(size)
        if len(pcm) != size:
            return handler.json({'error': '录音不完整，请再试一次。'}, 400)
        try:
            text = recognize(pcm)
        except Exception:
            return handler.json({'error': '本机转写暂时不可用，原批注未改动。'}, 503)
        return handler.json({'text': text})
    finally:
        _gate.release()
