// 段落批注：按跑视频的段落一段一段看，旁边是那一段当时用的提示词，批注按段保存在 段落批注.json
const $=id=>document.getElementById(id), video=$('video');
let projects=[],project=null,segs=[],doc={version:0,items:{}},cur=0,filter='all',noteTime=null,busy=false,toastTimer;
const tc=t=>{let n=Math.round((Number(t)||0)*1000);return `${String(Math.floor(n/60000)).padStart(2,'0')}:${String(Math.floor(n/1000)%60).padStart(2,'0')}.${String(n%1000).padStart(3,'0')}`};
const esc=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(t,err=false){clearTimeout(toastTimer);$('toast').textContent=t;$('toast').className=err?'error':'';$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,err?8000:2600)}
async function api(url,opt){const r=await fetch(url,opt);const d=await r.json();if(!r.ok)throw new Error(d.error||'操作失败。');return d}
const item=i=>doc.items[String(i)]||{mark:'',notes:[]};
const shots=i=>[...(segs[i]?.prompt||'').matchAll(/^(\d+)–(\d+)秒/gm)].map(m=>[+m[1],+m[2]]);
const segOffset=()=>segs[cur]?.video?0:(segs[cur]?.start||0);
const localTime=()=>Math.max(0,video.currentTime-segOffset());
function shotAt(i,t){const s=shots(i);let j=s.findIndex(([a,b])=>t>=a&&t<b);if(j<0&&s.length&&t>=s[s.length-1][0])j=s.length-1;return j<0?'':`镜${j+1}`}
const group=s=>s.title.split(' · ')[0];
function renderList(){
 const box=$('list');box.replaceChildren();let last='';let seen=0,good=0;
 segs.forEach((s,i)=>{const it=item(i);if(it.mark||it.notes.length)seen++;if(it.mark==='good')good++;
  if(filter==='good'&&it.mark!=='good')return;if(filter==='todo'&&(it.mark||it.notes.length))return;
  if(group(s)!==last){last=group(s);const h=document.createElement('h3');h.textContent=last;box.append(h)}
  const b=document.createElement('button');b.className=i===cur?'cur':'';
  const badge=it.mark==='good'?'⭐':it.mark==='bad'?'✕':it.mark==='ok'?'·':'';
  b.innerHTML=`<span class="num">${i+1}</span><span>${esc(s.title.split(' · ').slice(1).join(' · ')||s.title)}</span><span class="badge">${badge}${it.notes.length?' ✎'+it.notes.length:''}</span>`;
  b.onclick=()=>show(i);box.append(b)});
 $('progress').textContent=`已看 ${seen} / ${segs.length} 段 · ⭐ ${good}`;
 box.querySelector('.cur')?.scrollIntoView({block:'nearest'});
}
function renderPrompt(){if(!segs[cur])return;const t=localTime();const s=shots(cur);let j=s.findIndex(([a,b])=>t>=a&&t<b);
 const html=esc(segs[cur].prompt).replace(/^(\d+)–(\d+)秒.*$/gm,(line,a,b)=>(+a<=t&&t<+b)||(j<0&&+a===s[s.length-1]?.[0]&&t>=+a)?`<mark>${line}</mark>`:line);
 if($('prompt').dataset.h!==html){$('prompt').innerHTML=html;$('prompt').dataset.h=html;$('prompt').querySelector('mark')?.scrollIntoView({block:'nearest'})}}
function renderNotes(){const it=item(cur);$('notes').replaceChildren();
 document.querySelectorAll('.mark').forEach(b=>b.classList.toggle('on',b.dataset.mark===it.mark));
 it.notes.forEach(n=>{const a=document.createElement('article');a.innerHTML=`<div class="meta"><span><button class="go">${esc(n.shot||'')} ${tc(n.time)} ↗</button></span><button class="del">删除</button></div><div>${esc(n.text)}</div>`;
  a.querySelector('.go').onclick=()=>{video.currentTime=n.time+segOffset();video.pause()};
  a.querySelector('.del').onclick=()=>save({...it,notes:it.notes.filter(x=>x.id!==n.id)},'已删除');$('notes').append(a)})}
window.cockpitFinalSegment=()=>cur===segs.length-1||!!segs[cur]?.reviewEnd;
function show(i){if(i<0||i>=segs.length)return;cur=i;try{localStorage.setItem('seg-cur-'+project.id,i)}catch{}
 const s=segs[i];$('seg-title').textContent=s.title;$('seg-count').textContent=`第 ${i+1} / ${segs.length} 段 · ${(s.end-s.start).toFixed(1)} 秒`;
 video.ontimeupdate=null;
 if(s.video){video.src=`/api/project/${project.id}/segment-video?i=${i}`;video.onloadedmetadata=null}
 else{
  video.src=`/api/project/${project.id}/video`;
  video.onloadedmetadata=()=>{video.currentTime=s.start};
  video.ontimeupdate=()=>{if(video.currentTime>=s.end){if(window.cockpitFinalSegment())window.cockpitWatched?.();video.pause();video.currentTime=s.start}else if(video.currentTime<s.start-.01)video.currentTime=s.start};
 }
 video.load();noteTime=null;$('note').value='';$('note-where').textContent='';
 $('prompt').dataset.h='';renderPrompt();renderNotes();renderList()}
async function save(newItem,msg){if(busy)return;busy=true;try{doc=await api(`/api/project/${project.id}/segment-notes`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:doc.version,index:cur,item:newItem})});renderNotes();renderList();if(msg)toast(msg)}catch(e){toast(e.message,true)}finally{busy=false}}
function pin(){if(noteTime!==null)return;video.pause();noteTime=localTime();$('note-where').textContent=`· ${shotAt(cur,noteTime)} ${tc(noteTime)}`}
$('note').addEventListener('focus',pin);$('note').addEventListener('input',pin);
$('add').onclick=()=>{const text=$('note').value.trim();if(!text)return toast('先写下批注。',true);pin();const it=item(cur);
 save({...it,notes:[...it.notes,{time:noteTime,shot:shotAt(cur,noteTime),text}]},'批注已保存').then(()=>{$('note').value='';noteTime=null;$('note-where').textContent=''})};
document.querySelectorAll('.mark').forEach(b=>b.onclick=()=>{const it=item(cur);save({...it,mark:it.mark===b.dataset.mark?'':b.dataset.mark},'已标记')});
$('prev').onclick=()=>show(cur-1);$('next').onclick=()=>show(cur+1);
document.querySelectorAll('.seg-filter button').forEach(b=>b.onclick=()=>{filter=b.dataset.f;document.querySelectorAll('.seg-filter button').forEach(x=>x.classList.toggle('on',x===b));renderList()});
video.addEventListener('timeupdate',renderPrompt);video.addEventListener('seeked',renderPrompt);
document.addEventListener('keydown',e=>{const typing=['TEXTAREA','INPUT','SELECT'].includes(document.activeElement.tagName);
 if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();$('add').click();return}if(typing)return;
 if(e.key==='ArrowLeft'){e.preventDefault();show(cur-1)}if(e.key==='ArrowRight'){e.preventDefault();show(cur+1)}if(e.code==='Space'){e.preventDefault();video.paused?video.play():video.pause()}});
async function selectProject(id){project=projects.find(p=>p.id===id);if(!project)return;$('projects').value=id;
 const [loaded,notes]=await Promise.all([api(`/api/project/${id}/segments`),api(`/api/project/${id}/segment-notes`)]);
 if(project?.id!==id)return;
 segs=loaded.segments||[];doc=notes;
 history.replaceState(null,'',`?project=${id}`);$('to-timeline').href=`/?project=${id}&pin=1`;$('export').href=`/api/project/${id}/segment-notes?format=md`;
 cutReview(id);
 let i=0;try{i=Math.min(segs.length-1,Math.max(0,+localStorage.getItem('seg-cur-'+id)||0))}catch{}show(i)}
(async()=>{try{const all=(await api('/api/projects')).projects;
 for(const p of all){try{if(((await api(`/api/project/${p.id}/segments`)).segments||[]).length)projects.push(p)}catch{}}
 if(!projects.length){$('seg-title').textContent='还没有分好段的视频。';return}
 for(const p of projects){const o=document.createElement('option');o.value=p.id;o.textContent=p.name.replace(/\.mp4$/i,'');$('projects').append(o)}
 $('projects').onchange=()=>selectProject($('projects').value);
 const want=new URLSearchParams(location.search).get('project');await selectProject(projects.some(p=>p.id===want)?want:projects[0].id)}catch(e){toast(e.message,true)}})();
