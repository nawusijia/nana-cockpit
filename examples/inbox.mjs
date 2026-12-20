// Per browser only. A reminder never writes to the approval tools.
export const stamp=v=>JSON.stringify([v.id,v.version,v.count]);
export function collect(rows,i){
 const names=new Set();
 return (rows||[]).filter(v=>{
  if(i!==0||!/白膜预演/.test(v.title))return true;
  if(names.has(v.title))return false;
  names.add(v.title);return true;
 });
}
export function syncInbox(state,lists){
 const added=[];
 lists.forEach((rows,i)=>{
  if(!rows)return;
  const old=state[i],next=[];
  for(const item of collect(rows,i)){
   const key=stamp(item);
   const seen=old?.find(e=>e.key===key);
   // Previews remain accessible without asking the pilot to sign off.
   const quiet=i===0&&/白膜预演/.test(item.title);
   const unread=!quiet&&(seen?seen.unread:old?true:!next.some(e=>e.unread));
   if(unread&&old&&!seen)added.push(item.title);
   next.push({key,unread});
  }
  state[i]=next;
 });
 return added;
}
