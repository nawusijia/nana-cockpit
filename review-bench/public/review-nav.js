// 各页共用同一排入口。当前项没有链接，误点时不打断播放或编辑。
(() => {
  const nav = document.querySelector('.review-nav');
  const modes = [
    ['video', '看片', '/', '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="M10 8.5 16 12l-6 3.5z" fill="currentColor" stroke-width="1.2"/>'],
    ['images', '看图', '/images.html', '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="m3 17 5-5 3 3 5-6 5 6"/>'],
    ['script', '看剧本', '/script.html', '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 12h8M8 16h6"/>'],
    ['web', '看网页', '/web.html', '<circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.5" ry="10"/><path d="M2 12h20"/>']
  ];
  for (const [id, label, href, icon] of modes) {
    const active = nav.dataset.current === id;
    const item = document.createElement(active ? 'span' : 'a');
    item.className = 'mode-' + id;
    if (active) item.setAttribute('aria-current', 'page');
    else item.href = href;
    item.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24">${icon}</svg>${label}`;
    nav.append(item);
  }

  // 分组和分场跳转要避开吸顶工具栏，窗口变窄或展开添加表单时高度会变。
  const bar = nav.closest('.bar');
  if (bar) new ResizeObserver(() => {
    document.documentElement.style.setProperty('--review-offset', (bar.offsetHeight + 12) + 'px');
  }).observe(bar);
})();

// Receipts only affect reminders in this browser. Never write to review documents.
(()=>{
 const kind=['video','images','script','web'].indexOf(document.querySelector('.review-nav')?.dataset.current);
 if(kind<0||self!==top)return;
 const storage='cockpit.read.v1',player=document.getElementById('video');
 const selected=()=>new URLSearchParams(location.search).get(['project','g','script','webpage'][kind]);
 function rows(){try{return JSON.parse(localStorage.getItem(storage)||'[]')}catch{return []}}
 const has=key=>rows().some(([i,k])=>i===kind&&k===key);
 let key='',timer,btn;
 function paintReceipt(){
  if(!btn)return;
  const done=has(key);btn.disabled=!key||done;
  btn.textContent=done?'✓ 已看':'看完了';
  btn.title='取消本作品在驾驶舱的未看提醒，不改变审批结果';
 }
 function receipt(){
  if(!key||JSON.parse(key)[0]!==selected()||has(key))return;
  try{localStorage.setItem(storage,JSON.stringify([...rows().slice(-499),[kind,key]]));paintReceipt()}
  catch{if(btn)btn.textContent='保存失败'}
 }
 function schedule(){
  clearTimeout(timer);
  if(kind===0||!key||document.hidden)return;
  const target=key;
  timer=setTimeout(()=>{if(!document.hidden&&target===key)receipt()},1800);
 }
 function ready(row){
  if(!row||row.id!==selected())return;
  key=JSON.stringify([row.id,row.version||'',row.imageCount||0]);
  paintReceipt();schedule()
 }
 window.cockpitReviewReady=ready;
 if(kind===0&&player){
  btn=document.createElement('button');btn.type='button';btn.id='watch-done';btn.addEventListener('click',receipt);
  const bar=document.querySelector('.project-bar,.seg-title-row');
  btn.style.cssText='white-space:nowrap;flex:none;border:1px solid var(--line);padding:6px 10px;border-radius:8px;font-size:14px';
  bar.append(btn);paintReceipt();
  player.addEventListener('loadstart',()=>{key='';paintReceipt()});
  player.addEventListener('loadedmetadata',()=>{
   const id=selected();
   if(id&&new URL(player.currentSrc).pathname.startsWith('/api/project/'+id+'/'))ready({id})
  });
  player.addEventListener('ended',()=>{
   if(!document.getElementById('seg-title')||window.cockpitFinalSegment?.())receipt()
  });
  window.cockpitWatched=receipt;
  if(player.readyState>=1&&selected())ready({id:selected()});
  window.addEventListener('storage',e=>{if(e.key===storage)paintReceipt()});
 }
 document.addEventListener('visibilitychange',schedule);
 if(window.cockpitPendingReview)ready(window.cockpitPendingReview);
})();
