import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const roster=['Agent-1','Agent-2','Agent-3','Agent-4','Agent-5','Agent-6','Agent-7','Agent-8'];
const file=fileURLToPath(new URL('../crew-goals.json',import.meta.url));
function fail(status,message){throw Object.assign(new Error(message),{status})}
function note({text,current,target,unit=''}){
 if(typeof text!=='string'||!text.trim()||text.length>100)fail(400,'请写下 1 至 100 个字的小目标');
 if(target==null&&current==null)return {text:text.trim()};
 if(!Number.isSafeInteger(target)||target<1||target>999999999||!Number.isSafeInteger(current)||current<0||current>999999999||
    typeof unit!=='string'||unit.length>6)fail(400,'进度请填非负整数，目标值至少为 1，单位最多 6 个字');
 return {text:text.trim(),current,target,unit:unit.trim()};
}
export function readBoard(path=file){
 let book={};
 try{book=JSON.parse(fs.readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
 if(!book||typeof book!=='object'||Array.isArray(book))throw Error('Invalid board');
 return Object.fromEntries(roster.map(n=>{
  const row=book[n]??{version:0,active:null,history:[]};
  if(!Number.isSafeInteger(row.version)||!Array.isArray(row.history)||!Object.hasOwn(row,'active'))throw Error('Invalid entry');
  return [n,row];
 }));
}
// One portal process. Keep read / check / atomic replace together without yielding.
export function change(data,path=file){
 if(!roster.includes(data?.name))fail(400,'请选择机组成员');
 const board=readBoard(path),row=board[data.name];
 if(data.version!==row.version)fail(409,'这张便签已更新，请重新打开后再试');
 const now=new Date().toISOString();
 switch(data.action){
  case 'save':
   row.active={...note(data),createdAt:row.active?.createdAt??now,updatedAt:now};
   break;
  case 'finish':
   if(!row.active)fail(409,'当前没有小目标');
   if(row.active.target&&row.active.current<row.active.target)fail(400,'先更新进度，达到目标值后再盖章');
   row.history.unshift({...row.active,finishedAt:now});
   row.active=null;
   break;
  case 'undo':{
   if(row.active||!row.history.length)fail(409,'只有空位才能取回上一张');
   const {finishedAt,...last}=row.history.shift();
   row.active=last;
   break;
  }
  default:fail(400,'操作无效');
 }
 row.version++;
 const tmp=path+'.'+randomUUID()+'.tmp';
 try{fs.writeFileSync(tmp,JSON.stringify(board,null,2)+'\n',{flag:'wx'});fs.renameSync(tmp,path)}
 finally{fs.rmSync(tmp,{force:true})}
 return board;
}
export async function goalRoute(req,res,url,send,port,path=file){
 if(url.pathname!=='/cockpit/goals')return false;
 const reply=(status,data)=>{send(res,status,data);return true};
 try{
  if(req.method==='GET')return reply(200,{board:readBoard(path)});
  if(req.method!=='POST')return reply(405,{error:'不支持的操作'});
  const h=req.headers;
  if(!['127.0.0.1:'+port,'localhost:'+port].includes(h.host)||h.origin!=='http://'+h.host||
   h['content-type']?.split(';')[0]!=='application/json')return reply(403,{error:'请从本机驾驶舱贴便签'});
  const chunks=[];let size=0;
  for await(const c of req){if((size+=c.length)>4096)return reply(413,{error:'内容过长'});chunks.push(c)}
  let data;
  try{data=JSON.parse(Buffer.concat(chunks).toString())}catch{return reply(400,{error:'无法读懂便签'})}
  return reply(200,{board:change(data,path)});
 }catch(e){return reply(e.status||503,{error:e.status?e.message:'便签暂时无法读写，请刷新核对'})}
}
