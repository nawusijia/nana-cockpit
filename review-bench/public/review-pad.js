// The existing TourBox profile emits arrows, Ctrl+Home, Ctrl+End and mouse wheel.
// Handle these only on the active review surface, without a global keyboard hook.
function reviewPad(o){
  const {input,video,save,notify}=o, stage=o.stage||video.parentElement;
  const byId=id=>document.getElementById(id);
  const local=['127.0.0.1','localhost'].includes(location.hostname);
  const mic=document.createElement('button');
  mic.type='button';mic.id='review-mic';
  mic.title='旋钮左下方的半圆键（Ctrl + End）开始或结束本机转写，最长 60 秒。Esc 取消。';
  mic.setAttribute('aria-live','polite');
  mic.style.cssText='border:1px solid currentColor;border-radius:7px;padding:6px 10px;font:inherit;font-size:13px;white-space:nowrap;cursor:pointer;flex:none';
  if(video)byId('new-note').before(mic);else save.before(mic);
  const status=document.createElement('div');
  status.id='review-recording-state';
  status.style.cssText='position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:1000;padding:9px 17px;background:#162022;color:#fff;border:1px solid #5d7474;border-radius:12px;box-shadow:0 3px 14px #0005;font-size:14px;pointer-events:none';
  status.hidden=true;document.body.append(status);
  let job=null, spoken=false;
  function label(s,active=false){
    status.hidden=!job;
    status.textContent=active?'🔴 录音中 '+s.split('·').pop().trim()+'　再按半圆键结束':s;
    mic.textContent=s;mic.style.color=active?'#ff9887':(video?'var(--mint)':'var(--gold)');
    mic.setAttribute('aria-pressed',String(active));
  }
  function idle(){label('语音批注');}
  idle();
  const release=j=>{
    clearInterval(j.tick);clearTimeout(j.timeout);
    j.stream?.getTracks().forEach(t=>t.stop());
  };
  function end(j,msg){
    if(job!==j)return;
    job=null;release(j);j.controller.abort();
    if(j.rec?.state==='recording')j.rec.stop();
    idle();if(msg)notify(msg);
  }
  function stop(j){
    if(j.rec?.state!=='recording')return;
    j.rec.stop();release(j);label('转写中…');
    j.timeout=setTimeout(()=>end(j,'本机转写超时，请再试一次。'),90000);
  }
  async function transcribe(j){
    if(job!==j)return;
    release(j);
    try{
      // Convert to mono 16 kHz PCM in memory. No recording is stored on disk.
      const ctx=new OfflineAudioContext(1,1,16000);
      const audio=await ctx.decodeAudioData(await new Blob(j.parts).arrayBuffer());
      if(job!==j)return;
      const pcm=Int16Array.from(audio.getChannelData(0),x=>Math.max(-32768,Math.min(32767,x*32768)));
      const r=await fetch('/api/review-voice',{method:'POST',headers:{'Content-Type':'application/x-review-pcm'},body:pcm,signal:j.controller.signal});
      const result=await r.json();
      if(job!==j)return;
      if(!r.ok)throw Error(result.error||'转写失败，请再试一次。');
      const text=result.text?.trim();
      if(!text)return end(j,'没有听清，请靠近麦克风再试一次。');
      if(o.target()!==j.target||!o.ready()||input.value!==j.original)return end(j,'画面或批注已改变，没有写入这次转写。');
      input.value+=(input.value&&!/\s$/.test(input.value)?'\n':'')+text;
      input.dispatchEvent(new Event('input',{bubbles:true}));
      spoken=true;end(j);
      input.focus({preventScroll:true});input.setSelectionRange(input.value.length,input.value.length);
      input.scrollTop=input.scrollHeight;
      notify('已填入草稿，按回车保存，按半圆键继续说。');
    }catch(err){end(j,err.name==='Error'?err.message:'这段录音无法读取，请再试一次。');}
  }
  async function toggle(){
    if(job){
      if(job.rec?.state==='recording')stop(job);
      else if(!job.rec)end(job,'已取消。');
      return;
    }
    if(!local)return;
    if(!o.ready())return notify('请先打开要批注的画面。');
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)return notify('当前窗口不支持麦克风，请用本机浏览器打开审片台。');
    if(o.prepare&&!o.prepare())return;
    if(video&&document.fullscreenElement)document.exitFullscreen().catch(()=>{});
    const j=job={target:o.target(),original:input.value,controller:new AbortController(),parts:[]};
    label('等待麦克风…');
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
      j.stream=stream;
      if(job!==j||j.target!==o.target()||document.hidden){release(j);return end(j);}
      if(video)video.pause();
      j.rec=new MediaRecorder(stream);
      j.rec.ondataavailable=e=>{if(e.data.size)j.parts.push(e.data)};
      j.rec.onstop=()=>transcribe(j);
      j.rec.onerror=()=>end(j,'录音中断，请再试一次。');
      j.rec.start();o.pin?.();mic.scrollIntoView({block:'nearest'});
      const start=performance.now();label('停止 · 0s',true);
      j.tick=setInterval(()=>{
        const t=Math.floor((performance.now()-start)/1000);
        if(t>=60)stop(j);else label('停止 · '+t+'s',true);
      },250);
    }catch(err){end(j,err.name==='NotAllowedError'?'请允许本机审片台使用麦克风。':'没有可用的麦克风，请检查输入设备。');}
  }
  mic.onclick=toggle;
  input.title='回车保存，Shift + 回车换行。按旋钮左下方的半圆键开始或结束口述。';
  mic.hidden=!local;
  if(video)document.querySelector('.editor-top').style.cssText+=';gap:5px;flex-wrap:wrap';
  input.addEventListener('input',()=>{if(!input.value)spoken=false});
  save.addEventListener('click',()=>{if(!job)spoken=false});
  window.addEventListener('pagehide',()=>{if(job)end(job)});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&job&&(!job.rec||job.rec.state==='recording'))end(job,'页面已隐藏，录音取消。')});
  function block(e){e.preventDefault();e.stopImmediatePropagation()}
  function pending(){notify(job?.rec?.state==='inactive'?'正在本机转写，请稍等。':'请先按半圆键结束录音，或按 Esc 取消。')}
  document.addEventListener('click',e=>{
    if(job && e.target!==mic){block(e);pending();return}
    if(!video && spoken && input.value.trim() && e.target.closest('#prev,#next,#close,#stage')){
      block(e);notify('语音草稿还没保存，请按回车确认或清空文字。');
    }
  },true);
  function canMove(){
    if(job){pending();return false}
    if(!o.allowMove())return false;
    if(!video&&input.value.trim()){notify('请先保存或清空这条批注。');return false}
    return true;
  }
  if(video){
    video.addEventListener('play',()=>{
      if(job){video.pause();return}
      // Let Windows route media keys to the browser once this clip has been played.
      if(navigator.mediaSession){
        navigator.mediaSession.setActionHandler('pause',()=>video.pause());
        navigator.mediaSession.setActionHandler('play',()=>{if(!job&&video.paused)o.press()});
      }
    });
    byId('projects').addEventListener('change',()=>{if(job)end(job);spoken=false},true);
  }
  const editable=el=>el?.closest('textarea,input:not([type=range]),select,[contenteditable=true],[role=textbox]');
  const modal=()=>document.querySelector('dialog[open]');
  document.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||modal()||e.altKey||e.metaKey)return;
    const k=e.key, field=editable(e.target);
    if(job&&k==='Escape'){block(e);end(job,'已取消，原批注保留。');return}
    if(e.ctrlKey&&!e.shiftKey&&(k==='End'||e.code==='End')&&(!field||job||field===input||field.tagName==='SELECT')){
      block(e);
      if(e.repeat)return;
      if(!local)return notify('请用这台电脑上的本机审片台录音。');
      if(!video && !job && !byId('lb').classList.contains('on')){
        const tile=document.querySelector('.tile:hover')||document.querySelector('.tile:focus');
        if(!tile)return notify('请把鼠标移到要批注的图片上，再按半圆键。');
        tile.click();
      }
      toggle();return;
    }
    if(!job&&!o.ready()){
      if(!video && e.ctrlKey && k==='Home' && !field && !e.shiftKey && !byId('lb').classList.contains('on')){
        const tile=e.target.closest('.tile')||[...document.querySelectorAll('.tile')].find(el=>el.getBoundingClientRect().bottom>110);
        if(tile){block(e);if(!e.repeat)tile.click()}
      }
      return;
    }
    if(job){
      if(!['Control','Shift','Alt','Meta'].includes(k)){block(e);if(!e.repeat)pending()}
      return;
    }
    if(k==='Enter'&&!e.shiftKey&&!e.ctrlKey&&(e.target===input||spoken&&!field&&e.target.tagName!=='BUTTON')){
      block(e);
      if(!e.repeat&&input.value.trim()&&!save.disabled){save.click();input.blur()}
      return;
    }
    if(spoken&&input.value.trim()){
      if(!video&&['Escape','ArrowLeft','ArrowRight'].includes(k)&&(!field||k==='Escape')){
        block(e);notify('请先保存或清空这条语音草稿。');return;
      }
    }
    if(video && !e.ctrlKey && !e.shiftKey && !field && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(k)){
      block(e);
      if(canMove()){
        const step={ArrowUp:-1,ArrowDown:1,ArrowLeft:-0.1,ArrowRight:0.1};
        o.move(step[k]);
      }
      return;
    }
    if(field||e.shiftKey)return;
    if(e.ctrlKey&&k==='Home'){
      block(e);if(!e.repeat&&canMove()){if(video)o.press();else byId('close').click()}return;
    }
    if(video||e.ctrlKey||!['ArrowUp','ArrowDown'].includes(k))return;
    block(e);if(canMove())o.move(k==='ArrowUp'?-1:1);
  },true);
  // Only the gallery uses a mouse wheel. Never seek a video on page scroll.
  if(video)return;
  let sum=0,last=0;
  function wheel(e){
    if(!o.ready()||modal()||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||!e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
    e.preventDefault();
    if(!canMove())return;
    const t=performance.now();
    if(t-last>200||sum*e.deltaY<0)sum=0;
    last=t;sum+=e.deltaY;
    if(!e.deltaMode&&Math.abs(sum)<35)return;
    sum=0;o.move(Math.sign(e.deltaY));
  }
  stage.addEventListener('wheel',wheel,{passive:false});

}

