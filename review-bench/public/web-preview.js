// 在作品自己的 origin 内运行。只通过审批页每次截图传入的专用通道回传。
(() => {
  if (parent === window) return;
  const sample = document.createElement('canvas');
  sample.width = sample.height = 32;
  const probe = sample.getContext('2d', {willReadFrequently: true});
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width && r.height && r.top < innerHeight && r.bottom > 0 && r.left < innerWidth && r.right > 0;
  };
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  // SVG foreignObject 只会还原 <video> 的外壳。暂停后取这一帧，跳转中要等到新位置解码。
  function videoTime(seconds) {
    const ms = Math.round(seconds * 1000);
    return String(Math.floor(ms / 60000)).padStart(2,'0') + ':' +
      String(Math.floor(ms / 1000) % 60).padStart(2,'0') + '.' + String(ms % 1000).padStart(3,'0');
  }
  function titleFor(node) {
    if (!node) return '';
    const id = node.getAttribute('aria-labelledby')?.split(/\s+/)[0];
    return (node.getAttribute('aria-label') || (id && document.getElementById(id)?.textContent) || node.title || '').trim();
  }
  async function videoFrame(v) {
    const source = v.currentSrc || v.src;
    const deadline = performance.now() + 3000;
    while (!v.error && (v.seeking || v.readyState < 2) && performance.now() < deadline)
      await nextFrame();
    if (!v.isConnected || !visible(v) || source !== (v.currentSrc || v.src))
      throw Error('样片已切换，请重新截图。');
    if (v.error || v.seeking || v.readyState < 2 || !v.videoWidth || !v.videoHeight)
      throw Error('视频还没加载到这一帧，等能看到画面后再截一次。');
    const frame = document.createElement('canvas');
    const ratio = Math.min(1, 2560 / Math.max(v.videoWidth, v.videoHeight));
    frame.width = Math.max(1, Math.round(v.videoWidth * ratio));
    frame.height = Math.max(1, Math.round(v.videoHeight * ratio));
    const name = titleFor(v) || titleFor(v.closest('dialog[open], [role=dialog]')) || '视频';
    const place = name.slice(0,76) + ' · ' + videoTime(v.currentTime);
    try {
      frame.getContext('2d').drawImage(v,0,0,frame.width,frame.height);
      return {image:frame.toDataURL('image/jpeg',.97), place};
    } catch {
      throw Error('浏览器无法截取这个视频。');
    }
  }
  async function capture() {
    // 模态播放器处在顶层，复制整页会丢掉它，甚至截成被遮住的另一个视频。
    const modal = [...document.querySelectorAll('dialog:modal,[role=dialog][aria-modal=true]')].filter(visible).at(-1);
    const videos = [...(modal || document).querySelectorAll('video')].filter(v => {
      if (!visible(v) || (!v.controls && !v.currentSrc && !v.src && !v.srcObject)) return false;
      return v.checkVisibility ? v.checkVisibility({opacityProperty:true, visibilityProperty:true})
        : getComputedStyle(v).visibility === 'visible';
    });
    for (const v of videos) if (!v.paused) v.pause();
    const frames = videos.length ? await Promise.all(videos.map(videoFrame)) : [];
    const single = frames.length === 1 ? frames[0] : null;
    if (single && (modal || document.fullscreenElement)) return single;
    const canvases = [...document.querySelectorAll('canvas')].filter(visible);
    const pictures = new Map();
    // WebGL 未保留缓冲区。排在作品绘制回调之后、浏览器合成之前读取，跳过限帧时的空帧。
    for (let attempt = 0; canvases.length && attempt < 36; attempt++) {
      await nextFrame();
      for (const c of canvases) {
        if (pictures.has(c)) continue;
        probe.clearRect(0,0,32,32);
        probe.drawImage(c,0,0,32,32);
        if (probe.getImageData(0,0,32,32).data.some((v,i) => i%4 !== 3 && v > 1))
          pictures.set(c, c.toDataURL('image/png'));
      }
      if (pictures.size === canvases.length) break;
    }
    if (canvases.length && !pictures.size && !single) throw Error('没有读到画面，请等加载完成再截。');
    const place = single?.place || ['where','place'].map(id => document.getElementById(id)?.textContent.trim()).filter(Boolean).join(' · ');
    const width = innerWidth, height = innerHeight;
    const factor = Math.min(Math.max(1, devicePixelRatio), 2560/Math.max(width,height));
    const out = document.createElement('canvas');
    out.width = Math.round(width*factor);
    out.height = Math.round(height*factor);
    const ctx = out.getContext('2d');
    ctx.scale(factor, factor);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,width,height);
    // 把地图、按钮等界面也留在截图上。绘制失败时仍然保留原始 3D 画面。
    try {
      const copy = document.documentElement.cloneNode(true);
      // 保留展开的地图、手记等局部滚动位置，cloneNode 不会复制 scrollTop。
      const children = copy.querySelectorAll('body *');
      document.querySelectorAll('body *').forEach((node, i) => {
        if (!node.scrollTop && !node.scrollLeft) return;
        Array.from(node.children).forEach((child, j) => {
          if (getComputedStyle(child).position !== 'sticky')
            children[i].children[j].style.translate = -node.scrollLeft+'px '+(-node.scrollTop)+'px';
        });
      });
      videos.forEach((v, i) => pictures.set(v, frames[i].image));
      const orig = [...document.querySelectorAll('canvas,img,video')];
      const nodes = copy.querySelectorAll('canvas,img,video');
      nodes.forEach((node,i) => {
        const src = orig[i];
        if (node.localName === 'video' && !pictures.has(src)) { node.remove(); return; }
        if (!visible(src)) return;
        if (node.localName === 'canvas' && !pictures.has(src)) return;
        const img = document.createElement('img');
        for (const attr of node.attributes) if (!/^(src|srcset|on)/i.test(attr.name)) img.setAttribute(attr.name, attr.value);
        if (pictures.has(src)) img.src = pictures.get(src);
        else if (src.complete && src.naturalWidth) {
          const tmp = document.createElement('canvas');
          tmp.width = src.naturalWidth; tmp.height = src.naturalHeight;
          tmp.getContext('2d').drawImage(src,0,0);
          img.src = tmp.toDataURL('image/jpeg', .94);
        }
        if (node.localName === 'video') {
          const style = getComputedStyle(src);
          img.style.objectFit = style.objectFit;
          img.style.objectPosition = style.objectPosition;
          img.style.backgroundColor = style.backgroundColor;
          img.style.borderRadius = style.borderRadius;
        }
        img.style.width = src.offsetWidth+'px';
        img.style.height = src.offsetHeight+'px';
        img.style.display = getComputedStyle(src).display;
        node.replaceWith(img);
      });
      copy.querySelectorAll('script,link,meta,iframe,object,embed,audio,source').forEach(n => n.remove());
      const css = document.createElement('style');
      css.textContent = [...document.styleSheets].map(s => Array.from(s.cssRules,r => r.cssText).join('\n')).join('\n')
        + '\n*{animation-play-state:paused!important;transition:none!important}';
      copy.querySelectorAll('style').forEach(n => n.remove());
      copy.querySelector('head').append(css);
      copy.style.position = 'relative';
      copy.style.top = -scrollY+'px';
      copy.style.left = -scrollX+'px';
      const xml = new XMLSerializer().serializeToString(copy);
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'"><foreignObject width="100%" height="100%">'+xml+'</foreignObject></svg>';
      const layer = new Image();
      layer.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await layer.decode();
      ctx.drawImage(layer,0,0,width,height);
      return {image: out.toDataURL('image/jpeg', .96), place, video:single?.image};
    } catch {
      if (single) return single;
      if (!pictures.size) throw Error('这个页面请用系统截图后粘贴。');
      return {image: pictures.values().next().value, place};
    }
  }
  addEventListener('message', async event => {
    if (event.source !== parent || event.data !== 'cockpit:take-shot' || !event.ports[0]) return;
    if (!['http://127.0.0.1:'+location.port, 'http://localhost:'+location.port].includes(event.origin)) return;
    const port = event.ports[0];
    try { port.postMessage(await capture()); }
    catch (err) { port.postMessage({error:err.message}); }
    finally { port.close(); }
  });
})();
