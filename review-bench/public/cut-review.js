// Separate editorial approval from the old "ok" (average) rating.
const cutReview=(()=>{
 const bar=document.createElement('div'),whole=document.createElement('button'),link=document.createElement('a');
 bar.className='cut-bar';link.textContent='剪辑台 ↗';link.target='_blank';link.rel='noopener';
 bar.append(whole,link);
 const host=document.querySelector('.project-bar,.seg-title-row');
 if(!['127.0.0.1','localhost'].includes(location.hostname))return ()=>{};
 host.append(bar);
 let id,state,writing=false,generation=0;
 const apiUrl=op=>'/api/cut/'+op+'?id='+encodeURIComponent(id);
 function paint(){
  const ready=state&&document.getElementById('projects').value===id;
  const all=ready&&state.complete;
  const issue=state?.rows.find(c=>c.issue)?.issue;
  whole.disabled=!ready||writing||!!issue;
  whole.textContent=issue||(!ready?'核对素材…':writing?'正在同步…':all?'撤回整片':'整片 OK · 送入剪辑台 ↗');
  whole.title=ready?'整片共 '+state.rows.length+' 段，按看片顺序导入':'';
  whole.classList.toggle('send',!!ready&&!all);
  link.hidden=!all;
  link.textContent='✓ 已导入 '+(ready?state.rows.length:0)+' 段 · 剪辑台 ↗';
  link.href='/cut.html?project='+encodeURIComponent(id);
 }
 async function sync(body,tab){
  const n=++generation;
  const target=link.href,project=id;
  try{
   const r=await fetch(apiUrl(body?'approve':'state'),body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
   const x=await r.json();
   if(!r.ok)throw Error(x.error);
   if(body){
    if(tab&&!tab.closed)tab.location.replace(target);
    try{localStorage.setItem('cut-revision',project+'|'+x.revision)}catch{}
   }
   if(n!==generation)return;
   state=x;
   if(x.stale)toast('素材版本已变化，请重新确认片段。',true);
   if(body)toast(body.ok?'已按顺序导入全部 '+x.selected.length+' 段'+(!tab?'，点击「剪辑台」打开':''):'已从剪辑台撤回整片，既有剪映草稿不变');
  }catch(e){if(tab&&!tab.closed)tab.close();if(n===generation){state=null;toast(e.message,true);if(body)sync()}}
  finally{if(n===generation){writing=false;paint();if(!state)whole.textContent='素材暂不可用'}}
 }
 whole.onclick=()=>{
  if(!state||writing||document.getElementById('projects').value!==id)return;
  const ok=!state.complete;
  const tab=ok?window.open('about:blank','_blank'):null;
  if(tab){
   tab.opener=null;
   tab.document.title='正在打开剪辑台';
   tab.document.body.textContent='正在按顺序载入全部 '+state.rows.length+' 段…';
  }
  writing=true;paint();
  sync({version:state.version,revision:state.revision,scope:'whole',ok},tab);
 };
 window.addEventListener('storage',e=>{if(!writing&&id&&e.key==='cut-revision'&&e.newValue?.startsWith(id+'|'))sync()});
 return projectId=>{id=projectId;state=null;writing=false;paint();sync()};
})();
