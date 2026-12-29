'use strict';
const $=id=>document.getElementById(id), film=$('film'), rail=$('scroll'), track=$('track'), US=1000000;
let id=new URLSearchParams(location.search).get('project')||'',data,clips=[],titles=[],total=0,index=-1,at=0;
let running=false,drag=false,resume=false,selected=null,key,notice,source='',frame,loadId=0;
let titleMode=false;
const stamp=us=>{const n=Math.floor(us/1000);return String(Math.floor(n/60000)).padStart(2,'0')+':'+String(Math.floor(n/1000)%60).padStart(2,'0')+'.'+String(n%1000).padStart(3,'0')};
function clearMessage(){clearTimeout(notice);$('msg').hidden=true}
function msg(text,duration=6500){clearMessage();$('msg').textContent=text;$('msg').hidden=false;notice=setTimeout(clearMessage,duration)}
function node(parent,tag,text){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el}
function button(parent,text,fn){const b=node(parent,'button',text);b.onclick=fn;return b}
function url(op){return '/api/cut/'+op+'?id='+encodeURIComponent(id)}
async function fetchData(op,body){
 const r=await fetch(url(op),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
 const d=await r.json();if(!r.ok)throw Error(d.error);return d
}
function stop(){running=false;film.pause();cancelAnimationFrame(frame);$('play').textContent='▶ 播放'}
function play(){
 if(pendingTitle())return;
 if(selected)reset();
 if(at>=total-1)go(0);
 running=true;$('play').textContent='Ⅱ 暂停';
 film.play().catch(e=>{if(e.name!=='AbortError'){stop();msg('素材暂时无法播放，请检查原片。')}});
 cancelAnimationFrame(frame);frame=requestAnimationFrame(tick)
}
function advance(){
 if(!running)return;
 if(index+1===clips.length){stop();at=total;paint();return}
 go(clips[index+1].time);play()
}
function tick(){
 if(!running)return;
 const c=clips[index];
 if(!film.seeking&&film.readyState>=2){
  const elapsed=Math.round(film.currentTime*US)-c.offset;
  if(elapsed>=c.duration){
   const next=clips[index+1];
   if(next&&next.file===c.file&&next.offset===c.offset+c.duration){
    go(c.time+elapsed,false);frame=requestAnimationFrame(tick);return
   }
   return advance()
  }
  at=c.time+Math.max(0,elapsed);paint()
 }
 frame=requestAnimationFrame(tick)
}
film.onended=advance;
function go(t,seek=true){
 if(!clips.length)return;
 const target=Math.max(0,Math.min(Math.round(t),total-1));
 const i=clips.findLastIndex(c=>c.time<=target),c=clips[i];
 if(i!==index&&index!==-1&&pendingTitle())return;
 at=target;
 if(i!==index){
  index=i;
  $('name').textContent=c.title;
  $('source').textContent=(c.direct?'独立原段':'源片引用')+'　'+c.file+'　 ·　'+stamp(c.offset)+' — '+stamp(c.offset+c.duration);
  $('source').title=$('source').textContent;
  for(const el of [$('reel'),$('blocks')])Array.from(el.children).forEach((e,k)=>e.classList.toggle('on',k===i));
  $('reel').children[i].scrollIntoView({block:'nearest'});
  reset();listTitles()
 }
 if(source!==c.file){source=c.file;film.src=mediaUrl(c.src)}
 if(seek)film.currentTime=(c.offset+at-c.time)/US;
 toolsState();
 paint()
}
function paint(){
 const c=clips[index];if(!c)return;
 $('clock').textContent=stamp(at)+' / '+stamp(total);
 $('head').style.left=at/total*100+'%';track.setAttribute('aria-valuenow',Math.round(at/1000));
 const x=track.offsetWidth*at/total;
 if(!drag&&(x>rail.scrollLeft+rail.clientWidth||x<rail.scrollLeft))rail.scrollLeft=x-rail.clientWidth/3;
 const t=currentTitle();
 const o=$('overlay');o.textContent=t?.text||'';
 o.classList.toggle('on',!!t&&selected===t);
 if(t){
  const scale=Math.min(film.clientWidth/c.width,film.clientHeight/c.height),w=c.width*scale,h=c.height*scale;
  o.style.maxWidth=w*.88+'px';
  o.style.top=film.clientHeight/2+h*({上:-.29,中:0,下:.31}[t.position])+'px';
  o.style.fontSize=h*(t.style==='对白'?.054:.077)+'px';
  o.style.color={重点:'#ffd13d',吐槽:'#ff9bcc',对白:'#fff'}[t.style]
 }
 if(!selected&&document.activeElement!==$('at')&&!$('words').value)$('at').value=((at-c.time)/US).toFixed(3)
}
function draw(){
 if(!clips.length)return;
 const w=Math.min(500000,Math.round(rail.clientWidth*2**(Number($('zoom').value)/18)));
 track.style.width=w+'px';track.setAttribute('aria-valuemax',Math.round(total/1000));
 for(const k of ['ticks','blocks','letter'])$(k).replaceChildren();
 function span(k,text,start,dur){
  const e=node($(k),'span',text);e.style.left=start/total*100+'%';e.style.width=dur/total*100+'%';
  if(w*dur/total<17)e.classList.add('tiny');
  e.title=text;return e
 }
 const step=Math.max(.1,Math.ceil(total/US*95/w*10)/10)*US;
 for(let x=0;x<total;x+=step)span('ticks',stamp(x).slice(0,7),x,step);
 clips.forEach((c,i)=>{
  const el=span('blocks',c.title,c.time,c.duration);
  el.dataset.index=i;el.classList.toggle('on',i===index);
  el.title=c.title+' · '+stamp(c.duration)+' · 拖两端修剪，按 Alt 拖动换序';
  const width=w*c.duration/total;
  if(width<44)el.classList.add('narrow');
  if(width>=17)for(const edge of ['left','right']){
   const handle=node(el,'i','');handle.dataset.edge=edge;
   handle.title=edge==='left'?'拖动片头调整入点':'拖动片尾调整出点'
  }
  for(const t of titles.filter(t=>t.i===c.i)){
   const piece=span('letter',t.text,c.time+t.at,t.length);
   piece.title=t.text+' · 点击选中，Delete 删除花字';
   piece.setAttribute('role','button');piece.tabIndex=0;
   piece.setAttribute('aria-label','选择花字 '+t.text);
   piece.setAttribute('aria-pressed',String(t===selected));
   piece.dataset.titleIndex=titles.indexOf(t);
   piece.onclick=()=>selectTitle(t)
  }
 });
 queueThumbs();
 paint()
}
function scrub(e){
 const r=track.getBoundingClientRect();
 let t=(e.clientX-r.left)/r.width*total;
 const near=clips.find(c=>Math.abs(c.time-t)<total/r.width*5);
 if(near&&!e.shiftKey&&snapping)t=near.time;
 go(t)
}
$('play').onclick=()=>running?stop():play();
$('next').onclick=()=>seekVideo(clips[index+1]?.time??total-1);
$('prev').onclick=()=>seekVideo(clips[Math.max(0,index-1)].time);
function seekVideo(time){
 if(pendingTitle())return;
 stop();titleMode=false;if(selected)reset();go(time)
}
function currentTitle(){
 const c=clips[index];
 return c&&titles.find(t=>t.i===index&&at>=c.time+t.at&&at<c.time+t.at+t.length)
}
function highlightTitle(){
 for(const el of document.querySelectorAll('[data-title-index]')){
  el.setAttribute('aria-pressed',String(titles[+el.dataset.titleIndex]===selected))
 }
 $('overlay').classList.toggle('on',!!selected&&selected===currentTitle());
 toolsState()
}
function reset(){
 selected=null;$('editor').reset();$('cancel').hidden=true;$('add').textContent='添加花字';
 $('at').value=((at-clips[index].time)/US).toFixed(3);
 highlightTitle()
}
$('cancel').onclick=reset;
$('words').oninput=()=>{$('cancel').hidden=!selected&&!$('words').value};
function titleChanged(){
 if(!selected)return !!$('words').value.trim();
 return $('words').value!==selected.text||$('style').value!==selected.style||
  $('position').value!==selected.position||$('at').value===''||
  Number($('at').value)!==selected.at/US||Number($('length').value)!==selected.length/US
}
function pendingTitle(){
 if(!titleChanged())return false;
 msg('请先保存或取消当前花字');
 return true
}
$('here').onclick=()=>{stop();$('at').value=((at-clips[index].time)/US).toFixed(3)};
$('words').onfocus=stop;
function save(next){
 const ok=commitEdit({...snapshot(),titles:next});
 if(ok){titleMode=true;toolsState()}
 return ok
}
function selectTitle(t){
 if(!t||!titles.includes(t)||pendingTitle())return;
 clearMessage();stop();
 if(currentTitle()!==t)go(clips[t.i].time+t.at);
 titleMode=true;selected=t;
 $('words').value=t.text;$('style').value=t.style;$('position').value=t.position;
 $('at').value=t.at/US;$('length').value=t.length/US;
 $('add').textContent='保存修改';$('cancel').hidden=false;
 highlightTitle()
}
$('overlay').onclick=()=>selectTitle(currentTitle());
function removeTitle(t){
 if(!t||!titles.includes(t)||pendingTitle())return;
 if(save(titles.filter(x=>x!==t)))msg('已删除花字 · Ctrl+Z 可撤销',2000)
}
function listTitles(){
 const box=$('titles');box.replaceChildren();
 for(const t of titles.filter(t=>t.i===clips[index].i)){
  const row=node(box,'div','');
  const pick=button(row,stamp(t.at).slice(3)+'　'+t.text,()=>selectTitle(t));
  pick.dataset.titleIndex=titles.indexOf(t);pick.setAttribute('aria-pressed',String(t===selected));
  const del=button(row,'删除',()=>removeTitle(t));
  del.setAttribute('aria-label','删除花字 '+t.text)
 }
}
$('editor').onsubmit=e=>{
 e.preventDefault();stop();
 const c=clips[index],a=Math.round(Number($('at').value)*US),len=Math.round(Number($('length').value)*US),text=$('words').value.trim();
 if(!text||a<0||len<=0||a+len>c.duration)return msg('请填写花字，起止时间需在本段内。本段 '+(c.duration/US).toFixed(3)+' 秒。');
 const rest=titles.filter(t=>t!==selected);
 if(rest.some(t=>t.i===c.i&&a<t.at+t.length&&a+len>t.at))return msg('这段时间已有花字，请错开或点击原花字修改。');
 const next=[...rest,{i:c.i,at:a,length:len,text,style:$('style').value,position:$('position').value}];
 if(save(next.sort((x,y)=>x.i-y.i||x.at-y.at)))go(c.time+a)
};
$('make').onclick=async()=>{
 if(pendingTitle())return;
 stop();$('make').disabled=true;
 try{
  const d=await fetchData('draft',{version:data.version,revision:data.revision,edits:CutModel.strip(clips),titles});
  msg('已生成并回读「'+d.name+'」 · '+d.count+' 段 / '+d.titles+' 条花字。请在剪映本机草稿中打开。')
 }catch(e){msg(e.message)}finally{$('make').disabled=false}
};
async function load(){
 const request=++loadId;stop();$('make').disabled=true;
 try{
  const {projects}=await fetchData('list');if(request!==loadId)return;
  $('projects').replaceChildren();id=id||projects[0]?.id||'';
  if(!projects.some(p=>p.id===id))node($('projects'),'option',id?'当前影片 · 待确认':'尚无已确认的影片').value=id;
  for(const p of projects)node($('projects'),'option',p.name+' · '+p.count+' 段').value=p.id;
  $('projects').value=id;
  $('review').href=$('back').href=id?'/?project='+encodeURIComponent(id)+'&pin=1':'/';
  const next=id?await fetchData('timeline'):null;if(request!==loadId)return;
  data=next;clips=data?.clips||[];index=-1;source='';total=0;
  $('desk').hidden=!clips.length;$('empty').hidden=!!clips.length;$('make').disabled=!clips.length;
  $('help').textContent=data?.stale?'素材有更新，请在看片台重新确认。':'在看片台点一次「整片 OK」，全部段落会按原顺序进入时间线。';
  if(!clips.length)return;
  const option=$('projects').selectedOptions[0];
  if(option&&clips.every(c=>c.file===clips[0].file)){
   option.textContent=clips[0].file.split(/[\\/]/).pop()+' · '+clips.length+' 段';
   $('projects').title='看片台登记名：'+data.name;
  }else $('projects').title=data.name;
  openRoughCut()
 }catch(e){$('make').disabled=true;$('desk').hidden=true;$('empty').hidden=false;$('help').textContent=e.message}
}
$('projects').onchange=()=>{
 if(pendingTitle()){$('projects').value=id;return}
 id=$('projects').value;history.replaceState(null,'','?project='+encodeURIComponent(id));load()
};
window.addEventListener('storage',e=>{
 if(e.key!==key&&e.key!=='cut-revision')return;
 if(titleChanged()||running)return msg('看片台有更新，保存花字或暂停后刷新即可载入。');
 load()
});
