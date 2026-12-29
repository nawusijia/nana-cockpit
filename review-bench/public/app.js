const $=id=>document.getElementById(id), video=$('video');
let segments=[],segIndex=-1,project=null,doc=null,lockedTime=null,editId=null,frame='',busy=false,toastTimer,pendingFrame=false;
let marks=[],baseFrame='',drawing=false,viewMarks=null,dragStart=null,dragNow=null;
const tc=t=>{let n=Math.round((Number(t)||0)*1000);return `${String(Math.floor(n/60000)).padStart(2,'0')}:${String(Math.floor(n/1000)%60).padStart(2,'0')}.${String(n%1000).padStart(3,'0')}`};
const escapeHTML=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(text,error=false){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').className=error?'error':'';$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,error?8000:3200)}
function confirmAction(message){return new Promise(resolve=>{const d=$('confirm-dialog');$('confirm-message').textContent=message;const finish=answer=>{d.close();resolve(answer)};$('confirm-ok').onclick=()=>finish(true);$('confirm-cancel').onclick=()=>finish(false);d.oncancel=e=>{e.preventDefault();finish(false)};d.showModal();$('confirm-cancel').focus()})}
async function api(url,options){const r=await fetch(url,options);const data=await r.json();if(!r.ok)throw new Error(data.error||'操作失败。');return data}
const draftKey=()=>`timeline-draft-${project?.id}`;
// 不让每次按键、拼音候选变化都同步序列化并写入整张截图。
let draftTimer=null, composing=false, draftStarted=0;
function cancelDraftWrite(){
 clearTimeout(draftTimer);draftTimer=null;draftStarted=0;
}
function persistDraft(){
 cancelDraftWrite();
 if(!project)return;
 const text=$('note').value;
 if(!text&&!marks.length&&!editId){
  try{localStorage.removeItem(draftKey())}catch{}
  return 'empty';
 }
 // 未画圈时原图与预览相同，只存一份。旧草稿仍可直接读取。
 const d={text,time:lockedTime,id:editId,marks,frame,baseFrame:baseFrame===frame?undefined:baseFrame};
 try{localStorage.setItem(draftKey(),JSON.stringify(d));return 'full'}
 catch{
  try{localStorage.setItem(draftKey(),JSON.stringify({...d,frame:'',baseFrame:''}));return 'text'}
  catch{return 'failed'}
 }
}
// 打字时保持同一行提示。只在状态改变或存储失败时更新 DOM。
function draftHint(message){
 const hint=$('draft-hint');
 if(hint.textContent!==message)hint.textContent=message;
}
function flushDraft(){
 if(draftTimer===null&&!composing)return;
 const status=persistDraft();
 if(status==='text')draftHint('草稿已保留，截图空间不足，请及时保存批注');
 else if(status==='failed')draftHint('草稿暂存失败，请及时保存批注');
 else if(lockedTime!==null)draftHint('自动暂存 · 锁定 '+tc(lockedTime));
}
function queueDraft(){
 pin();
 if(composing)return;
 if(draftTimer===null)draftStarted=performance.now();
 clearTimeout(draftTimer);
 // 停笔后再暂存，长时间连续输入时也会定期备份。
 draftTimer=setTimeout(()=>{if(!composing)flushDraft()},Math.min(1500,Math.max(0,5000-(performance.now()-draftStarted))));
}
function capture(){try{if(video.readyState<2)return '';const c=document.createElement('canvas');c.width=Math.min(video.videoWidth||1280,1280);c.height=Math.round(c.width*video.videoHeight/video.videoWidth);c.getContext('2d').drawImage(video,0,0,c.width,c.height);return c.toDataURL('image/jpeg',.8)}catch{return ''}}
function updateEditor(){const t=lockedTime===null?video.currentTime:lockedTime;$('editor-label').textContent=`${editId?'编辑':'在'} ${tc(t)} ${editId?'的批注':'写批注'}`;$('draft-frame').hidden=!frame;if(frame)$('draft-frame').src=frame;$('save').textContent=editId?'保存修改':'保存批注'}
function clearDraft(){cancelDraftWrite();composing=false;try{if(project)localStorage.removeItem(draftKey())}catch{}lockedTime=null;editId=null;frame='';pendingFrame=false;marks=[];baseFrame='';if(drawing)setDrawing(false,false);drawMarks();$('note').value='';$('draft-hint').textContent='写字时自动暂停，锁定此刻画面';updateEditor();renderNotes()}
function pin(){if(lockedTime!==null)return;video.pause();lockedTime=video.currentTime;pendingFrame=video.seeking;frame=pendingFrame?'':capture();baseFrame=frame;updateEditor()}
function currentSeg(t){let i=segments.findIndex(s=>t>=s.start&&t<s.end);if(i<0&&segments.length&&t>=segments[segments.length-1].start)i=segments.length-1;return i}
function updatePrompt(){if(!segments.length)return;const i=currentSeg(video.currentTime);if(i===segIndex)return;segIndex=i;const s=segments[i];$('prompt-title').textContent=s?`${s.title}`:'当时用的提示词';$('prompt-range').textContent=s?`第 ${i+1} / ${segments.length} 段 · ${tc(s.start)} – ${tc(s.end)}`:'';$('prompt-text').textContent=s?s.prompt:'';$('prompt-text').scrollTop=0}
async function loadSegments(id){segments=[];segIndex=-1;try{segments=(await api(`/api/project/${id}/segments`)).segments||[]}catch{}$('prompt-panel').hidden=!segments.length;document.querySelector('main').classList.toggle('with-prompts',segments.length>0);updatePrompt()}
function updateClock(){$('clock').textContent=tc(video.currentTime);$('seek').value=video.currentTime;if(lockedTime===null)updateEditor();updatePrompt()}
function seek(t){video.pause();video.currentTime=Math.max(0,Math.min(video.duration||0,t));updateClock()}
async function selectProject(id){
 const nextProject=(await api('/api/projects')).projects.find(p=>p.id===id);if(!nextProject)return;
 const nextDoc=await api(`/api/project/${id}/notes`);
 // 两次请求都完成后才切换草稿归属，等待期间输入的字仍属于上一条影片。
 flushDraft();composing=false;pendingFrame=false;
 project=nextProject;doc=nextDoc;$('draft-hint').textContent='写字时自动暂停，锁定此刻画面';
 video.src=`/api/project/${id}/video`;video.load();$('video-error').hidden=true;$('projects').value=id;reviewStart.show('project',id);
 if(drawing)setDrawing(false,false);lockedTime=null;editId=null;frame='';marks=[];baseFrame='';viewMarks=null;$('note').value='';
 try{const draft=JSON.parse(localStorage.getItem(draftKey())||'null');if(draft?.text||draft?.marks?.length){$('note').value=draft.text||'';lockedTime=draft.time;editId=draft.id;frame=draft.frame||'';marks=draft.marks||[];baseFrame=draft.baseFrame??frame;$('draft-hint').textContent='已恢复上次未提交的草稿'}}catch{}
 $('storage').textContent=`自动保存到：${project.notesPath}`;updateEditor();renderNotes();
 await loadSegments(id);
 if(project?.id===id){
  $('segments-link').href=segments.length?'/segments.html?project='+encodeURIComponent(id):'/segments.html';
  $('segments-link').textContent=segments.length?'一段一段看':'浏览已分段影片';
  cutReview(id);
 }
}
$('seg-prev').onclick=()=>{const i=currentSeg(video.currentTime);const s=segments[Math.max(0,(video.currentTime-(segments[i]?.start??0)>1)?i:i-1)];if(s)seek(s.start+0.01)};
$('seg-next').onclick=()=>{const s=segments[currentSeg(video.currentTime)+1];if(s)seek(s.start+0.01)};
function renderNotes(){
 if(!doc)return;$('count').textContent=doc.notes.length;$('notes').replaceChildren();$('markers').replaceChildren();
 if(!doc.notes.length){const e=document.createElement('div');e.className='empty';e.textContent='拖到一个时间点，写下第一条批注。保存后点时间码，就能回到对应画面。';$('notes').append(e)}
 for(const n of doc.notes){
  const card=document.createElement('article');card.className='note-card'+(editId===n.id?' selected':'');
  card.innerHTML=`<div class="note-heading"><button class="note-time">${tc(n.time)} ↗</button><div class="note-actions"><button class="edit">编辑</button><button class="delete">删除</button></div></div>${n.framePath?`<img loading="lazy" src="/api/project/${project.id}/frame?id=${encodeURIComponent(n.id)}&v=${doc.version}" alt="${tc(n.time)} 的画面">`:''}<p>${escapeHTML(n.text)}</p>`;
  card.querySelector('.note-time').onclick=()=>{seek(n.time);viewMarks=n.marks?.length?{time:n.time,marks:n.marks}:null;drawMarks()};
  card.querySelector('.edit').onclick=async()=>{if(($('note').value.trim()||marks.length)&&editId!==n.id&&!(await confirmAction('编辑这条批注会替换当前草稿，继续吗？')))return;seek(n.time);lockedTime=n.time;editId=n.id;frame='';marks=(n.marks||[]).map(m=>[...m]);baseFrame='';viewMarks=null;drawMarks();$('note').value=n.text;persistDraft();updateEditor();renderNotes();$('note').focus()};
  card.querySelector('.delete').onclick=async()=>{if(!(await confirmAction(`删除 ${tc(n.time)} 的这条批注？`)))return;try{doc=await api(`/api/project/${project.id}/notes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'delete',id:n.id,version:doc.version})});if(editId===n.id)clearDraft();renderNotes();toast('已删除批注')}catch(e){toast(e.message,true)}};
  $('notes').append(card);
  if(video.duration){const mark=document.createElement('button');mark.className='marker';mark.style.left=`${Math.min(100,n.time/video.duration*100)}%`;mark.title=`${tc(n.time)} · ${n.text.slice(0,70)}`;mark.setAttribute('aria-label',mark.title);mark.onclick=()=>seek(n.time);$('markers').append(mark)}
 }
}
async function refreshProjects(preferred){
 const {projects}=await api('/api/projects');
 const latest=reviewStart.choose(projects,'project',p=>p.available,preferred);
 // 12-24：视频已经不在、又没批注的不列；同名白膜预演只列最新一版，写过批注的旧版照样留着（choose 已把列表倒成最新在前）
 $('projects').replaceChildren(...projects.filter((p,i)=>p.id===preferred||p.noteCount||p.available&&!(p.name.includes('白膜预演')&&projects.slice(0,i).some(q=>q.name===p.name&&q.available))).map(p=>new Option(p.name+(p.name.includes('白膜预演')&&projects.slice(0,projects.indexOf(p)).some(q=>q.name===p.name&&q.available)?`（上一版，${p.noteCount} 条批注）`:''),p.id)));
 if(latest)await selectProject(latest.id);
}
video.addEventListener('loadedmetadata',()=>{$('seek').max=video.duration;$('total').textContent=tc(video.duration);$('duration').textContent=`${video.duration.toFixed(1)} 秒`;$('ticks').replaceChildren();for(let i=0;i<=6;i++){const e=document.createElement('span');e.textContent=tc(video.duration*i/6).slice(0,5);$('ticks').append(e)}updateClock();renderNotes()});
video.addEventListener('seeked',()=>{if(lockedTime!==null&&Math.abs(video.currentTime-lockedTime)<.02){if(pendingFrame){pendingFrame=false;frame=capture();baseFrame=frame;if(marks.length)refreshMarkedFrame();persistDraft();updateEditor()}else if(drawing&&!baseFrame){baseFrame=capture();refreshMarkedFrame()}}drawMarks()});
video.addEventListener('timeupdate',()=>{
 updateClock();drawMarks();
 if(!video.paused&&!video.seeking&&segments[segIndex]?.reviewEnd&&video.currentTime>=segments[segIndex].end-0.25)window.cockpitWatched?.()
});video.addEventListener('play',()=>{$('play').textContent='Ⅱ 暂停';viewMarks=null;if(drawing)setDrawing(false,false);drawMarks()});video.addEventListener('pause',()=>{$('play').textContent='▶ 播放';drawMarks()});
video.addEventListener('error',()=>{$('video-error').textContent='这个视频暂时无法播放。可以重新选择视频；如果格式不受浏览器支持，请使用 MP4（H.264）版本。批注不会丢失。';$('video-error').hidden=false});
$('play').onclick=()=>video.paused?video.play().catch(e=>toast(e.message,true)):video.pause();video.onclick=$('play').onclick;
$('seek').addEventListener('input',()=>seek(Number($('seek').value)));$('back').onclick=()=>seek(video.currentTime-.1);$('forward').onclick=()=>seek(video.currentTime+.1);$('speed').onchange=()=>video.playbackRate=Number($('speed').value);$('fullscreen').onclick=()=>video.requestFullscreen().catch(e=>toast(e.message,true));
$('note').addEventListener('focus',()=>{
 pin();
 draftHint('自动暂存 · 锁定 '+tc(lockedTime));
});
$('note').addEventListener('compositionstart',()=>{composing=true});
$('note').addEventListener('compositionend',()=>{composing=false;queueDraft()});
$('note').addEventListener('input',e=>{if(!e.isComposing)queueDraft()});
$('note').addEventListener('blur',flushDraft);
document.addEventListener('visibilitychange',()=>{if(document.hidden)flushDraft()});
$('new-note').onclick=async()=>{if($('note').value.trim()&&!(await confirmAction('开始新批注会清空当前草稿，继续吗？')))return;clearDraft();pin();$('note').focus()};
$('save').onclick=async()=>{if(busy||!project)return;if(!$('note').value.trim())return toast(marks.length?'圈已画好，再写一句要怎么改。':'先写下批注。',true);pin();if(drawing)setDrawing(false);persistDraft();busy=true;$('save').disabled=true;try{doc=await api(`/api/project/${project.id}/notes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:doc.version,id:editId,text:$('note').value,time:lockedTime,frame,marks})});clearDraft();renderNotes();toast('批注已保存到项目')}catch(e){toast(e.message,true)}finally{busy=false;$('save').disabled=false}};
$('projects').onchange=()=>selectProject($('projects').value).catch(e=>toast(e.message,true));$('choose').onclick=()=>$('file').click();
$('file').onchange=()=>{const f=$('file').files[0];if(!f)return;const xhr=new XMLHttpRequest();xhr.open('POST','/api/upload');xhr.setRequestHeader('X-File-Name',encodeURIComponent(f.name));$('choose').disabled=true;const previous=project?.id;xhr.upload.onprogress=e=>{$('choose').textContent=e.lengthComputable?`读取视频 ${Math.round(e.loaded/e.total*100)}%`:'读取视频…'};xhr.onload=async()=>{try{const p=JSON.parse(xhr.responseText);if(xhr.status>=400)throw new Error(p.error);await refreshProjects(p.id);toast('视频已加入，可以开始批注')}catch(e){toast(e.message,true);if(previous)$('projects').value=previous}finally{$('choose').disabled=false;$('choose').textContent='＋ 选择视频';$('file').value=''}};xhr.onerror=()=>{toast('视频读取中断，请重新选择。',true);$('choose').disabled=false;$('choose').textContent='＋ 选择视频'};xhr.send(f)};
for(const kind of ['md','json'])$('export-'+kind).onclick=()=>{if(project)window.location.href=`/api/project/${project.id}/export?format=${kind}`};
document.addEventListener('keydown',e=>{if(e.isComposing||e.keyCode===229)return;const editing=['TEXTAREA','INPUT','SELECT'].includes(document.activeElement.tagName);if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();$('save').click();return}if(drawing&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();$('undo-mark').click();return}if(drawing&&e.key==='Escape'){setDrawing(false);return}if(editing)return;if(e.key.toLowerCase()==='c'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();$('draw').click();return}if(e.code==='Space'){e.preventDefault();$('play').click()}if(e.key==='ArrowLeft'){e.preventDefault();seek(video.currentTime-(e.shiftKey?1:.1))}if(e.key==='ArrowRight'){e.preventDefault();seek(video.currentTime+(e.shiftKey?1:.1))}});
window.addEventListener('beforeunload',flushDraft);
window.addEventListener('pagehide',flushDraft);
reviewStart.onReturn(()=>!busy);
// 11.23 在画面上画红圈：圈按画面宽高存成 0–1 的坐标，保存时把圈画进这条批注的截图里
const layer=$('marks-layer');
function contentRect(){const w=layer.clientWidth,h=layer.clientHeight,vw=video.videoWidth||16,vh=video.videoHeight||9,s=Math.min(w/vw,h/vh);return {x:(w-vw*s)/2,y:(h-vh*s)/2,w:vw*s,h:vh*s}}
function ellipse(ctx,m,r,lw){const x0=r.x+Math.min(m[0],m[2])*r.w,x1=r.x+Math.max(m[0],m[2])*r.w,y0=r.y+Math.min(m[1],m[3])*r.h,y1=r.y+Math.max(m[1],m[3])*r.h;ctx.save();ctx.beginPath();ctx.ellipse((x0+x1)/2,(y0+y1)/2,Math.max(2,(x1-x0)/2),Math.max(2,(y1-y0)/2),0,0,Math.PI*2);ctx.lineWidth=lw;ctx.strokeStyle='#ff2a2a';ctx.shadowColor='rgba(0,0,0,.55)';ctx.shadowBlur=lw*1.2;ctx.stroke();ctx.restore()}
function drawMarks(){const dpr=window.devicePixelRatio||1,w=layer.clientWidth,h=layer.clientHeight;if(layer.width!==Math.round(w*dpr)||layer.height!==Math.round(h*dpr)){layer.width=Math.round(w*dpr);layer.height=Math.round(h*dpr)}const ctx=layer.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);const near=t=>video.paused&&Math.abs(video.currentTime-t)<.06;let list=[];if(lockedTime!==null&&(drawing||near(lockedTime)))list=marks;else if(viewMarks&&near(viewMarks.time))list=viewMarks.marks;const r=contentRect();for(const m of list)ellipse(ctx,m,r,3.5);if(dragStart&&dragNow)ellipse(ctx,[...dragStart,...dragNow],r,3.5);$('undo-mark').disabled=!marks.length;$('clear-marks').disabled=!marks.length}
async function burn(src,list){if(!src||!list.length)return src;const img=new Image();img.src=src;await img.decode();const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);for(const m of list)ellipse(ctx,m,{x:0,y:0,w:c.width,h:c.height},Math.max(3,c.width/260));return c.toDataURL('image/jpeg',.85)}
async function refreshMarkedFrame(){if(!baseFrame&&!video.seeking)baseFrame=capture();if(!baseFrame)return;frame=await burn(baseFrame,marks);persistDraft();updateEditor()}
function setDrawing(on,focus=true){drawing=on;if(on){pin();viewMarks=null;if(!baseFrame&&!video.seeking&&Math.abs(video.currentTime-lockedTime)<.02)baseFrame=capture()}document.querySelector('.video-wrap').classList.toggle('drawing',on);$('draw').classList.toggle('on',on);$('draw').textContent=on?'✓ 画完了':'⭕ 画圈';$('draw-bar').hidden=!on;$('draft-hint').textContent=on?'画完圈，在下面写一句要怎么改':$('draft-hint').textContent;drawMarks();if(!on&&focus&&lockedTime!==null)$('note').focus()}
function norm(e){const b=layer.getBoundingClientRect(),r=contentRect(),c=v=>Math.min(1,Math.max(0,v));return [c((e.clientX-b.left-r.x)/r.w),c((e.clientY-b.top-r.y)/r.h)]}
layer.addEventListener('pointerdown',e=>{if(!drawing)return;e.preventDefault();layer.setPointerCapture(e.pointerId);dragStart=norm(e);dragNow=dragStart;drawMarks()});
layer.addEventListener('pointermove',e=>{if(!dragStart)return;dragNow=norm(e);drawMarks()});
layer.addEventListener('pointerup',async e=>{if(!dragStart)return;const a=dragStart,b=norm(e);dragStart=dragNow=null;if(Math.abs(a[0]-b[0])>.008&&Math.abs(a[1]-b[1])>.008){marks.push([a[0],a[1],b[0],b[1]].map(v=>Math.round(v*10000)/10000));await refreshMarkedFrame()}drawMarks()});
layer.addEventListener('pointercancel',()=>{dragStart=dragNow=null;drawMarks()});
$('draw').onclick=()=>setDrawing(!drawing);
$('undo-mark').onclick=async()=>{if(!marks.length)return;marks.pop();await refreshMarkedFrame();drawMarks()};
$('clear-marks').onclick=async()=>{if(!marks.length)return;marks=[];await refreshMarkedFrame();drawMarks()};
window.addEventListener('resize',drawMarks);video.addEventListener('loadedmetadata',drawMarks);
refreshProjects().catch(e=>toast(e.message,true));
