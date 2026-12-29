const webCapture = (() => {
  const get = id => document.getElementById(id);
  const editor = get('editor'), canvas = get('drawing'), ctx = canvas.getContext('2d');
  let image, place, target, drag, circles, busy = false, saving = false;
  // 单个内嵌视频可以在整页和同一时刻的原始帧之间切换。两张图各自保留画圈。
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.hidden = true;
  get('undo').before(toggle);
  let views = [], chosen = 0;
  function chooseView(index) {
    chosen = index;
    ({image, circles} = views[index]);
    const scale = Math.min(1,2560/Math.max(image.width,image.height));
    canvas.width = Math.max(1,Math.round(image.width*scale));
    canvas.height = Math.max(1,Math.round(image.height*scale));
    toggle.hidden = views.length < 2;
    toggle.textContent = index ? '看整页' : '放大视频帧';
    const label = place || '可以画多个圈，也可以直接附图。';
    get('result').textContent = toggle.hidden ? label : label + '　仅保存当前视图';
    draw();
  }
  toggle.onclick = () => {
    if (!saving && !drag && views.length === 2) chooseView(1-chosen);
  };
  function draw() {
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const weight = Math.max(2.5,canvas.width/390);
    for (const [x,y,a,b] of circles) {
      ctx.beginPath();
      ctx.ellipse((x+a)/2,(y+b)/2,Math.abs(x-a)/2,Math.abs(y-b)/2,0,0,Math.PI*2);
      ctx.lineWidth = weight+2;
      ctx.strokeStyle = '#ffffffda';
      ctx.stroke();
      ctx.lineWidth = weight;
      ctx.strokeStyle = '#fa2929';
      ctx.stroke();
    }
    get('undo').disabled = !circles.length || saving;
  }
  function point(e) {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height];
  }
  canvas.onpointerdown = e => {
    if (!e.isPrimary || e.button || saving) return;
    canvas.setPointerCapture(e.pointerId);
    drag = point(e);
    circles.push([...drag,...drag]);
  };
  canvas.onpointermove = e => {
    if (drag && e.isPrimary) { circles[circles.length-1] = [...drag,...point(e)]; draw(); }
  };
  canvas.onlostpointercapture = e => {
    if (!drag || !e.isPrimary) return;
    const [x,y,a,b] = circles.at(-1);
    if (Math.min(Math.abs(x-a), Math.abs(y-b)) < 4) {
      const r = canvas.width*.032;
      circles[circles.length-1] = [x-r,y-r,x+r,y+r];
    }
    drag = null;
    draw();
  };
  get('undo').onclick = () => { circles.pop(); draw(); };
  get('cancel').onclick = () => editor.close();
  editor.oncancel = e => { if (saving) e.preventDefault(); };
  editor.onclose = () => { views = []; toggle.hidden = true; image = null; canvas.width = 1; drag = null; };
  get('confirm').onclick = async () => {
    if (saving) return;
    saving = true;
    get('confirm').disabled = get('cancel').disabled = get('undo').disabled = toggle.disabled = true;
    get('result').textContent = '正在保存截图…';
    try {
      const body = JSON.stringify({id:target.id, image:canvas.toDataURL('image/jpeg',.94), place});
      const shots = await request(shotEndpoint(), {method:'POST',headers:{'Content-Type':'application/json'},body});
      if (!target.input) target = card({id:target.id,note:''}).shotTarget;
      target.renderShots(shots);
      editor.close();
      target.input.focus({preventScroll:true});
      target.input.closest('article').scrollIntoView({block:'nearest'});
    } catch (err) {
      get('result').textContent = '截图未保存，请重试。' + err.message;
    } finally {
      saving = false;
      get('confirm').disabled = get('cancel').disabled = toggle.disabled = false;
      get('undo').disabled = !circles.length;
    }
  };
  async function show(data, dest) {
    if (data.error) throw Error(data.error);
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(data.image)) throw Error('未能读取图片。');
    const sources = [data.image];
    if (typeof data.video === 'string' && /^data:image\/jpeg;base64,/.test(data.video)) {
      sources.push(data.video);
    }
    views = await Promise.all(sources.map(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return {image:img, circles:[]};
    }));
    place = data.place || '';
    target = dest;
    chooseView(0);
    get('confirm').textContent = dest.input ? '附到这条批注' : '新建图文批注';
    editor.showModal();
  }
  function openFile(file, dest) {
    if (!file || editor.open || busy) return;
    const reader = new FileReader();
    reader.onload = () => show({image:reader.result},dest).catch(() => showError('请选择 PNG、JPG 或 WebP 图片。'));
    reader.onerror = () => showError('无法读取图片。');
    reader.readAsDataURL(file);
  }
  function capture() {
    const frame = document.querySelector('iframe');
    return new Promise((resolve,reject) => {
      const {port1,port2} = new MessageChannel();
      const timer = setTimeout(() => {
        port1.close();
        reject(Error('预览还没准备好，请稍后再试。'));
      }, 8000);
      port1.onmessage = e => { clearTimeout(timer); port1.close(); resolve(e.data); };
      frame.contentWindow.postMessage('cockpit:take-shot',new URL(current.previewUrl).origin,[port2]);
    });
  }
  async function take(dest) {
    if (busy || editor.open) return;
    if (!current.htmlPath) {
      get('upload').value = '';
      get('upload').onchange = e => openFile(e.target.files[0],dest);
      get('upload').click();
      return;
    }
    busy = true;
    const button = get('take');
    button.textContent = '正在截图…';
    button.disabled = true;
    if (!pending.size) get('error').hidden = true;
    try { await show(await capture(),dest); }
    catch (err) { showError(err.message + ' 也可以按 Win + Shift + S 截图，再到批注框里粘贴。'); }
    finally { busy = button.disabled = false; button.textContent = '截图批注'; }
  }
  function init() {
    const button = get('take');
    button.disabled = false;
    button.onclick = () => {
      const blank = [...get('cards').querySelectorAll('textarea')].find(input => input.shotTarget.isBlank());
      take(blank?.shotTarget || {id:crypto.randomUUID()});
    };
    if (!current.htmlPath) {
      button.textContent = '添加截图';
      get('tip').textContent = '独立网址请按 Win + Shift + S 截图，在批注框粘贴，或选择图片。';
    }
    addEventListener('beforeunload', e => {
      if (editor.open) { e.preventDefault(); e.returnValue = true; }
    });
  }
  return {init, take, openFile};
})();
