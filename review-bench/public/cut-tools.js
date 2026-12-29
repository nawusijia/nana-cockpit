'use strict';
const {clamp}=CutModel;
const desk=$('desk'),undoStack=[],redoStack=[];
let originalState,lastWritten,sorting=false,snapping=true,pointer=null;
const mediaUrl=src=>url('media')+'&i='+src+'&v='+data.version;
const snapshot=()=>({edits:CutModel.strip(clips),titles,at});
function toolsState(){
 $('undo').disabled=!undoStack.length;$('redo').disabled=!redoStack.length;
 $('earlier').disabled=index<=0;$('later').disabled=index>=clips.length-1;
 const remove=$('remove');
 remove.disabled=titleMode?!selected:clips.length<2;
 remove.textContent=titleMode?'删除花字':'删除';
 remove.title=titleMode?(selected?'仅删除选中花字 Delete':'点选花字，或点击主视频切回片段'):'删除当前段，后续片段自动合拢 Delete';
 desk.classList.toggle('titleMode',titleMode)
}
function renderCut(state){
 clearMessage();stop();clips=CutModel.resolve(data.clips,state.edits);
 titles=state.titles;index=-1;total=CutModel.sum(clips);
 $('reel').replaceChildren();
 for(const c of clips){
  const b=button($('reel'),String(c.i+1).padStart(2,'0')+'　'+c.title,()=>seekVideo(c.time));
  node(b,'small',stamp(c.time)+'　 ·　'+(c.duration/US).toFixed(2)+' s')
 }
 $('count').textContent=clips.length+' 段';
 $('info').textContent=stamp(total)+'　·　'+data.fps+' fps　·　'+clips.length+' 段';
 draw();go(state.at||0)
}
function openRoughCut(){
 titleMode=false;
 undoStack.length=redoStack.length=0;
 const suffix=id+'.'+data.version;
 key='harbor.rough.v1.'+suffix;
 originalState=CutModel.initial(data.clips,JSON.parse(localStorage.getItem('harbor.captions.'+suffix)||'[]'));
 lastWritten=localStorage.getItem(key);
 $('saved').textContent=lastWritten?'已恢复本机粗剪':'整片导入';
 renderCut(lastWritten?JSON.parse(lastWritten):originalState)
}
function commitEdit(state,mode='edit'){
 try{
  if(state.titles.length>500)throw Error('花字数量超出限制');
  CutModel.resolve(data.clips,state.edits);
  if(lastWritten!==localStorage.getItem(key))throw Error('另一页已更新粗剪，刷新后再继续。');
  const raw=JSON.stringify(state);
  localStorage.setItem(key,raw);lastWritten=raw;
  const target=mode==='undo'?redoStack:undoStack;
  if(mode==='undo')undoStack.pop();else if(mode==='redo')redoStack.pop();else redoStack.length=0;
  target.push(snapshot());if(target.length>80)target.shift();
  renderCut(state);$('saved').textContent='粗剪已保存在本机';
  return true
 }catch(e){msg(e.message);return false}
}
function perform(op,value,i=index){
 if(!clips.length||i<0||pointer)return;
 if(op==='remove'&&titleMode){
  if(selected)removeTitle(selected);
  else msg('请先点选花字，或点击主视频选择片段');
  return
 }
 if(pendingTitle())return;
 if(selected&&op!=='undo'&&op!=='redo')return msg('已选中花字，点击主视频后再剪辑片段');
 stop();
 try{
  if(op==='undo'||op==='redo'){
   const s=(op==='undo'?undoStack:redoStack).at(-1);
   if(s)commitEdit(s,op);
   return
  }
  if(op==='restore'){commitEdit(originalState);return}
  const before=snapshot();
  const next=CutModel.transform(before,i,op,value,data.fps);
  if(next!==before&&commitEdit(next)){titleMode=false;toolsState()}
 }catch(e){msg(e.message)}
}
for(const op of ['undo','redo','restore','split','left','right','duplicate','remove'])$(op).onclick=()=>perform(op);
$('earlier').onclick=()=>perform('move',index-1);
$('later').onclick=()=>perform('move',index+1);
$('sort').onclick=()=>{
 sorting=!sorting;track.classList.toggle('sorting',sorting);
 $('sort').setAttribute('aria-pressed',sorting);
 if(sorting)msg('拖动主视频上的片段换序，拖动时间尺仍可定位')
};
$('snap').onclick=()=>{$('snap').setAttribute('aria-pressed',snapping=!snapping)};
function stepFrame(dir,large=false){stop();go(at+dir*(large?US:US/data.fps))}
$('backFrame').onclick=()=>stepFrame(-1);$('forwardFrame').onclick=()=>stepFrame(1);
function zoom(n,anchor){
 if(!clips.length)return;
 const px=anchor??clamp(at/total*track.offsetWidth-rail.scrollLeft,0,rail.clientWidth);
 const part=(rail.scrollLeft+px)/track.offsetWidth;
 $('zoom').value=clamp(n,0,115);draw();
 rail.scrollLeft=part*track.offsetWidth-px
}
$('zoom').oninput=()=>zoom(+$('zoom').value);
$('plus').onclick=()=>zoom(+$('zoom').value+9);
$('minus').onclick=()=>zoom(+$('zoom').value-9);
$('fit').onclick=()=>zoom(0);
rail.onwheel=e=>{
 if(!e.ctrlKey&&!e.altKey)return;
 e.preventDefault();zoom(+$('zoom').value-Math.sign(e.deltaY)*5,e.clientX-rail.getBoundingClientRect().left)
};
document.onkeydown=e=>{
 if(e.isComposing)return;
 if(e.key==='Escape'&&clips.length&&(selected||!$('cancel').hidden)){
  e.preventDefault();reset();track.focus({preventScroll:true});return
 }
 if(!clips.length||e.target.closest('input,select,textarea,[contenteditable=true],[role=separator]'))return;
 if(e.target.matches('#letter span')&&(e.code==='Space'||e.key==='Enter')){
  e.preventDefault();e.target.click();return
 }
 const key=e.key.toLowerCase(),ctrl=e.ctrlKey||e.metaKey;
 const command=ctrl?({b:'split',d:'duplicate',z:e.shiftKey?'redo':'undo',y:'redo'})[key]:
  ({q:'left',w:'right',delete:'remove',backspace:'remove'})[key];
 if(command){e.preventDefault();if(!e.repeat)perform(command);return}
 if(ctrl)return;
 if(e.code==='Space'){e.preventDefault();if(!e.repeat)$('play').click()}
 if(key==='arrowleft'||key==='arrowright'){
  e.preventDefault();const dir=key==='arrowleft'?-1:1;
  if(e.altKey)perform('move',index+dir);else stepFrame(dir,e.shiftKey)
 }
 if(key==='-'||key==='='){e.preventDefault();zoom(+$('zoom').value+(key==='-'?-9:9))}
};
function guide(t,label){
 const g=$('guide');g.hidden=false;g.style.left=clamp(t/total,0,1)*100+'%';
 g.dataset.label=label;g.classList.toggle('right',t/total*track.offsetWidth-rail.scrollLeft>rail.clientWidth-165)
}
function dragTarget(e){
 const rect=track.getBoundingClientRect();
 const t=clamp((e.clientX-rect.left)*total/rect.width,0,total);
 const p=pointer,c=clips[p.i];
 if(p.type==='scrub'){scrub(e);return}
 if(p.type==='move'){
  const slot=clips.filter(x=>x.time+x.duration/2<t).length;
  p.to=slot>p.i?slot-1:slot;
  guide(clips[slot]?.time??total,'移到第 '+(p.to+1)+' 段');
  return
 }
 const raw=data.clips.find(x=>x.i===c.src);
 let delta=(e.clientX-p.x+rail.scrollLeft-p.scroll)*total/rect.width;
 const edge=p.type==='left'?c.time:c.time+c.duration;
 if(snapping&&!e.shiftKey&&Math.abs(edge+delta-at)<total*5/rect.width&&Math.abs(edge-at)>US/data.fps)
   delta=at-edge;
 const v=p.value=CutModel.trim(c,raw,p.type,delta,data.fps);
 const point=p.type==='left'?v.offset:v.offset+v.duration;
 const local=point-c.offset;
 const block=$('blocks').children[p.i];
 block.style.left=(c.time+v.offset-c.offset)/total*100+'%';
 block.style.width=v.duration/total*100+'%';block.style.zIndex=2;
 guide(c.time+local,(p.type==='left'?'入点 ':'出点 ')+stamp(point)+' · '+(v.duration/US).toFixed(2)+' 秒');
 if(source!==c.file){source=c.file;film.src=mediaUrl(c.src)}
 film.currentTime=(p.type==='left'?point:Math.max(v.offset,point-US/data.fps))/US
}
track.onpointerdown=e=>{
 if(e.button!==0||pointer||e.target.closest('.resize,#letter span'))return;
 if(selected&&pendingTitle())return;
 titleMode=!!e.target.closest('#letter');
 if(selected)reset();else toolsState();
 const el=e.target.closest('[data-index]'),i=el?+el.dataset.index:index;
 const type=el&&(sorting||e.altKey)?'move':e.target.dataset.edge||'scrub';
 pointer={type,i,x:e.clientX,scroll:rail.scrollLeft,to:i};
 drag=true;resume=running&&type==='scrub';stop();
 track.focus({preventScroll:true});track.setPointerCapture(e.pointerId);
 if(type==='scrub')scrub(e)
};
track.onpointermove=e=>{if(pointer&&track.hasPointerCapture(e.pointerId))dragTarget(e)};
function endDrag(cancel){
 if(!pointer)return;
 const p=pointer;pointer=null;drag=false;$('guide').hidden=true;
 if(p.type!=='scrub'){
  draw();go(at);
  if(!cancel&&p.type==='move'){
   if(p.i!==p.to)perform('move',p.to,p.i);else go(clips[p.i].time)
  }else if(!cancel&&p.value&&p.value.duration!==clips[p.i].duration){
   perform('trim',p.value,p.i)
  }
 }
 if(resume)play();resume=false
}
track.onpointerup=()=>endDrag(false);
track.onpointercancel=track.onlostpointercapture=()=>endDrag(true);

const panelKey='harbor.rough.layout.v1';
const defaults={divider:280,textGrip:34,videoGrip:100};
const sizes={...defaults,...JSON.parse(localStorage.getItem(panelKey)||'{}')};
const sizeMap={divider:'area',textGrip:'text',videoGrip:'video'};
function room(k){
 if(k==='divider')return [163,Math.max(280,innerHeight-290)];
 return k==='textGrip'?[24,128]:[36,300]
}
function layout(){
 for(const [k,prop] of Object.entries(sizeMap)){
  const [low,high]=room(k),value=clamp(sizes[k],low,high);
  desk.style.setProperty('--'+prop,value+'px');
  $(k).setAttribute('aria-valuemin',low);$(k).setAttribute('aria-valuemax',high);$(k).setAttribute('aria-valuenow',value)
 }
 if(clips.length)paint()
}
function resizeLane(k,value,finish=false){
 sizes[k]=clamp(Math.round(value),...room(k));
 // Keep the divider still under the pointer. Only make extra room on release.
 if(finish&&k!=='divider'){
  const fit=sizes.textGrip+sizes.videoGrip+146;
  if(!sizes.autoFit&&sizes.divider<fit)sizes.preferred=sizes.divider;
  if(sizes.autoFit||sizes.divider<fit){
   sizes.divider=Math.max(sizes.preferred??defaults.divider,fit);
   sizes.autoFit=true
  }
 }else if(k==='divider'){
  sizes.preferred=sizes.divider;sizes.autoFit=false
 }
 layout()
}
function saveLayout(){localStorage.setItem(panelKey,JSON.stringify(sizes))}
for(const handle of document.querySelectorAll('.resize')){
 const k=handle.dataset.grip||handle.id;
 let start=null;
 handle.onpointerdown=e=>{
  if(e.button!==0)return;
  e.stopPropagation();handle.setPointerCapture(e.pointerId);
  start={y:e.clientY,base:clamp(sizes[k],...room(k)),initial:sizes[k]};
  document.body.classList.add('sizing');handle.classList.add('active')
 };
 handle.onpointermove=e=>{
  if(!start)return;
  resizeLane(k,start.base+(e.clientY-start.y)*(k==='divider'?-1:1))
 };
 handle.onlostpointercapture=()=>{
  if(!start)return;
  const grew=sizes[k]>start.initial;
  start=null;document.body.classList.remove('sizing');handle.classList.remove('active');
  if(grew||sizes.autoFit)resizeLane(k,sizes[k],true);
  saveLayout();draw()
 };
 handle.ondblclick=()=>{resizeLane(k,defaults[k],true);saveLayout();draw()};
 handle.onkeydown=e=>{
  if(!['ArrowUp','ArrowDown','Home'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  const delta=(e.key==='ArrowUp'?-8:8)*(k==='divider'?-1:1);
  resizeLane(k,e.key==='Home'?defaults[k]:clamp(sizes[k],...room(k))+delta,true);saveLayout();draw()
 }
}
window.addEventListener('resize',()=>{layout();draw()});
// A single offscreen decoder supplies lightweight thumbnails, without writing any media.
const sampler=document.createElement('video'),canvas=document.createElement('canvas'),thumbs=new Map();
canvas.width=160;canvas.height=90;sampler.muted=true;sampler.preload='metadata';sampler.playsInline=true;
let pending=[],sampling=false,thumbTimer;
function queueThumbs(){
 pending=[];
 for(const c of clips){
  const el=$('blocks').children[c.i];
  if(!el||el.offsetWidth<18)continue;
  const t=c.offset+Math.min(c.duration/2,US);
  const url=mediaUrl(c.src),hash=data.version+'|'+c.file+'|'+t;
  if(thumbs.has(hash))el.style.backgroundImage=thumbs.get(hash);
  else pending.push({url,hash,t,el,file:c.file})
 }
 clearTimeout(thumbTimer);thumbTimer=setTimeout(pumpThumbs,250)
}
function waitMedia(event){
 return new Promise((resolve,reject)=>{
  const done=()=>finish(true),fail=()=>finish(false);
  const timer=setTimeout(fail,6000);
  function finish(ok){
   clearTimeout(timer);sampler.removeEventListener(event,done);sampler.removeEventListener('error',fail);
   if(ok)resolve();else reject(Error('缩略图不可用'))
  }
  sampler.addEventListener(event,done);sampler.addEventListener('error',fail)
 })
}
async function pumpThumbs(){
 if(sampling||!pending.length)return;
 if(drag||running||document.hidden){thumbTimer=setTimeout(pumpThumbs,1400);return}
 sampling=true;
 const {url,file,t,el,hash}=pending.shift();
 try{
  if(sampler.dataset.path!==file||sampler.readyState<1){
   sampler.dataset.path=file;sampler.src=url;await waitMedia('loadedmetadata')
  }
  if(sampler.readyState<2||Math.abs(sampler.currentTime-t/US)>.001){
   sampler.currentTime=t/US;await waitMedia('seeked')
  }
  const ctx=canvas.getContext('2d');
  const scale=Math.min(canvas.width/sampler.videoWidth,canvas.height/sampler.videoHeight);
  const w=sampler.videoWidth*scale,h=sampler.videoHeight*scale;
  ctx.fillStyle='#10151f';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(sampler,(160-w)/2,(90-h)/2,w,h);
  const img='url('+canvas.toDataURL('image/jpeg',.72)+')';
  if(thumbs.size>=240)thumbs.delete(thumbs.keys().next().value);
  thumbs.set(hash,img);el.style.backgroundImage=img
 }catch{sampler.dataset.path=''}
 finally{
  sampling=false;
  if(pending.length)thumbTimer=setTimeout(pumpThumbs,60);
  else{sampler.removeAttribute('src');sampler.load();sampler.dataset.path=''}
 }
}
layout();load();

