const $ = id => document.getElementById(id);
const pending = new Set();
let current, endpoint;

async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '保存失败，请重试。');
  return data;
}

function card(item = {id: crypto.randomUUID(), note: ''}) {
  const el = $('card').content.firstElementChild.cloneNode(true);
  const input = el.querySelector('textarea');
  const state = el.querySelector('small');
  const reply = el.querySelector('.reply span');
  const retry = el.querySelector('.retry');
  const attach = el.querySelector('.attach');
  const shots = el.querySelector('.shots');
  if (item.reply || item.note) state.textContent = '已保存';
  function renderShots(list) {
    shots.replaceChildren();
    for (const shot of list) {
      const link = document.createElement('a');
      link.href = shotEndpoint() + '/' + shot.key + '.jpg';
      link.target = '_blank';
      link.rel = 'noopener';
      const image = new Image();
      image.src = link.href;
      image.alt = '批注截图';
      link.append(image, (shot.place ? shot.place + ' · ' : '') + '查看大图 ↗');
      shots.append(link);
    }
    if (list.length && !pending.has(save)) state.textContent = '已保存';
  }
  let saved = item.note, timer, sending = false;
  input.value = saved;
  reply.textContent = item.reply || '还没有回复';
  $('cards').append(el);
  renderShots(item.shots || []);
  const target = {id:item.id, input, renderShots,
    isBlank: () => !input.value && !saved && !item.reply && !shots.childElementCount && !pending.has(save)};
  input.shotTarget = target;
  attach.onclick = () => webCapture.take(target);
  if (!current.htmlPath) attach.textContent = '补图片';
  input.onpaste = event => {
    const file = [...event.clipboardData.files].find(f => f.type.startsWith('image/'));
    if (file) {
      event.preventDefault();
      webCapture.openFile(file, target);
    }
  };

  async function save() {
    clearTimeout(timer);
    if (sending || !pending.has(save)) return;
    sending = true;
    retry.hidden = true;
    state.textContent = '正在保存…';
    try {
      while (input.value !== saved) {
        const note = input.value;
        const body = JSON.stringify({id: item.id, note, previous: saved});
        const doc = await request(endpoint, {
          method: 'POST', headers: {'Content-Type': 'application/json'}, body,
          keepalive: new Blob([body]).size < 64000
        });
        saved = note;
        reply.textContent = doc.items.find(n => n.id === item.id).reply || '还没有回复';
      }
      state.textContent = '已保存';
      pending.delete(save);
      if (!pending.size) $('error').hidden = true;
    } catch (err) {
      state.textContent = '还没保存。' + err.message;
      retry.hidden = false;
    } finally {
      sending = false;
    }
  }
  input.oninput = () => {
    pending.add(save);
    state.textContent = '正在保存…';
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  input.onblur = retry.onclick = save;
  return input;
}

async function start() {
  const {webpages} = await request('/api/webpages');
  current = reviewStart.choose(webpages, 'webpage', w => w.available);
  if (!current) throw Error('还没有登记网页。');
  for (const w of webpages) $('list').add(new Option(w.title + ' · ' + w.version, w.id));
  $('list').value = current.id;
  $('list').disabled = false;
  $('list').onchange = () => {
    const id = $('list').value;
    $('list').value = current.id;
    if (pending.size) {
      for (const save of pending) save();
      showError('批注还没保存好，等显示「已保存」再切换。');
      return;
    }
    location.assign('?webpage=' + encodeURIComponent(id) + '&pin=1');
  };
  reviewStart.show('webpage', current.id);
  reviewStart.onReturn(() => !pending.size);
  document.title = current.title + ' · ' + current.version + ' · 看网页';
  $('by').textContent = current.author + ' 制作 · ' + current.date;
  $('focus').textContent = current.focus;
  $('open').href = current.previewUrl;
  $('open').hidden = false;
  const main = document.querySelector('main');
  main.hidden = false;
  const preview = new URL(current.previewUrl);
  if (current.htmlPath) preview.searchParams.set('reviewCapture', '1');
  if(current.available)main.querySelector('iframe').addEventListener('load',()=>{
    window.cockpitPendingReview=current;window.cockpitReviewReady?.(current)
  },{once:true});
  main.querySelector('iframe').src = preview.href;
  endpoint = '/api/webpage/' + current.id + '/notes';
  const doc = await request(endpoint);
  const items = doc.items.filter(n => n.note.trim() || n.reply || n.shots?.length);
  items.forEach(card);
  if (!items.length) card();
  $('add').disabled = false;
  $('add').onclick = () => card().focus();
  webCapture.init();
}

function shotEndpoint() { return '/api/webpage/' + current.id + '/shots'; }

function showError(message) {
  $('error').textContent = message;
  $('error').hidden = false;
}
addEventListener('pagehide', () => { for (const save of pending) save(); });
addEventListener('beforeunload', event => {
  if (pending.size) {
    for (const save of pending) save();
    event.preventDefault();
    event.returnValue = true;
  }
});
start().catch(err => showError(err.message));
