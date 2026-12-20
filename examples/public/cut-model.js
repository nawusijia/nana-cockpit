'use strict';
const CutModel=(()=>{
 const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));
 const sum=rows=>rows.reduce((n,c)=>n+c.duration,0);
 const strip=rows=>rows.map(({src,offset,duration})=>({src,offset,duration}));
 function initial(rows,titles=[]){
  return {edits:rows.map(({i,offset,duration})=>({src:i,offset,duration})),
   titles:titles.flatMap(t=>{
    const i=rows.findIndex(c=>c.i===t.i);
    return i<0?[]:[{...t,i}]
   }),at:0}
 }
 function resolve(rows,edits){
  if(!Array.isArray(edits)||!edits.length||edits.length>2000)throw Error('时间线需要 1 到 2000 段');
  const byId=new Map(rows.map(c=>[c.i,c]));
  let time=0;
  return edits.map(({src,offset,duration},i)=>{
   const raw=byId.get(src);
   if(!raw||!Number.isSafeInteger(offset)||!Number.isSafeInteger(duration)||duration<=0||
    offset<raw.offset||offset+duration>raw.offset+raw.duration)throw Error('片段范围无效，请检查原片版本');
   const c={...raw,i,src,time,offset,duration};time+=duration;return c
  })
 }
 // Each resulting piece points to one prior timeline instance, even for repeated sources.
 function transform(state,i,op,value,fps){
  const parts=state.edits.map((c,from)=>({...c,from})),c=parts[i];
  const frame=Math.round(1000000/fps),L=c.duration;
  const start=sum(parts.slice(0,i));
  const pos=clamp(state.at-start,0,L-1);
  let local=pos,focus=i;
  if(['split','left','right'].includes(op)){
   const n=Math.round((value??pos)*fps/1000000);
   const cut=Math.round(n*1000000/fps);
   if(cut<frame-1||cut>L-frame+1)throw Error('请把播放头移到片段内，两端至少留一帧');
   const a={...c,duration:cut},b={...c,offset:c.offset+cut,duration:L-cut};
   if(op==='split'){parts.splice(i,1,a,b);focus++;local=0}
   if(op==='left'){parts[i]=b;local=0}
   if(op==='right'){parts[i]=a;local=Math.max(0,cut-frame)}
  }else if(op==='trim'){
   parts[i]={...c,offset:value.offset,duration:value.duration};
   local=value.edge==='left'?0:Math.max(0,value.duration-frame)
  }else if(op==='remove'){
   if(parts.length<=1)throw Error('至少保留一个片段');
   parts.splice(i,1);focus=Math.min(i,parts.length-1);local=0
  }else if(op==='duplicate'){
   parts.splice(i+1,0,{...c});focus++;local=0
  }else if(op==='move'){
   focus=clamp(value,0,parts.length-1);
   if(focus===i)return state;
   parts.splice(i,1);parts.splice(focus,0,c)
  }else throw Error('未知的剪辑操作');
  const titles=[];
  parts.forEach((p,j)=>{
   const shift=p.offset-state.edits[p.from].offset;
   for(const t of state.titles){
    if(t.i!==p.from)continue;
    const a=Math.max(0,t.at-shift),b=Math.min(p.duration,t.at+t.length-shift);
    if(b>a)titles.push({...t,i:j,at:a,length:b-a})
   }
  });
  return {edits:strip(parts),titles,at:sum(parts.slice(0,focus))+local}
 }
 function trim(c,raw,edge,delta,fps){
  const min=Math.round(1000000/fps);
  const diff=Math.round(Math.round(delta*fps/1000000)*1000000/fps);
  const a=c.offset,b=a+c.duration;
  const left=edge==='left'?clamp(a+diff,raw.offset,b-min):a;
  const right=edge==='right'?clamp(b+diff,a+min,raw.offset+raw.duration):b;
  return {offset:left,duration:right-left,edge}
 }
 return {initial,transform,resolve,strip,trim,clamp,sum};
})();
if(typeof module!=='undefined')module.exports=CutModel;
