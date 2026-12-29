import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {change,readBoard,roster,goalRoute} from './goals.mjs';
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cockpit-goals-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return path.join(dir,'board.json');
}
const first={action:'save',name:'Agent-1',version:0,text:'测试',current:4,target:100,unit:'人'};
test('8 independent seats, updates survive reload, stale writes refused',t=>{
 const f=setup(t);
 assert.equal(Object.keys(readBoard(f)).length,8);
 change(first,f);
 for(const n of roster.slice(1))change({...first,name:n,text:n},f);
 assert.throws(()=>change({...first,action:'finish',version:1},f),/进度/);
 assert.throws(()=>change(first,f),/已更新/);
 change({...first,current:101,version:1},f);
 const saved=readBoard(f);
 assert.equal(saved['Agent-1'].active.current,101);
 assert.equal(saved['Agent-8'].active.text,'Agent-8');
});
test('finish, undo, finish, repost and retain dated history',t=>{
 const f=setup(t);
 const post=(action,version,text)=>change({action,name:'Agent-3',version,text},f)['Agent-3'];
 post('save',0,'一');assert.equal(post('finish',1).active,null);
 assert.equal(post('undo',2).active.text,'一');
 post('finish',3);post('save',4,'二');
 assert.throws(()=>post('undo',5),/空位/);
 const {history}=post('finish',5);
 assert.deepEqual(history.map(n=>n.text),['二','一']);
 assert.ok(Date.parse(history[0].finishedAt));
 assert.equal(readBoard(f)['Agent-3'].history.length,2);
});
test('invalid input or corrupt data never replaces a note',t=>{
 const f=setup(t);
 for(const bad of [{name:'__proto__'},{text:' '},{text:'长'.repeat(101)},{target:0},{current:-1},{current:'1'},{action:'remove'}])
  assert.throws(()=>change({...first,...bad},f));
 fs.writeFileSync(f,'{');
 assert.throws(()=>change(first,f));
 assert.equal(fs.readFileSync(f,'utf8'),'{');
});
test('local same-origin mutations only, bounded JSON, read-only GET',async t=>{
 const f=setup(t),host='127.0.0.1:47800';
 async function request(method,headers={},body=JSON.stringify(first)){
  const req=Object.assign(Readable.from([Buffer.from(body)]),{method,headers:{host,origin:'http://'+host,'content-type':'application/json',...headers}});
  let status;
  assert.ok(await goalRoute(req,{},new URL('http://'+host+'/cockpit/goals'),(_,s)=>status=s,47800,f));
  return status;
 }
 assert.equal(await request('GET'),200);
 assert.equal(await request('POST',{origin:'https://example.com'}),403);
 assert.equal(await request('POST',{},'!'),400);
 assert.equal(await request('POST',{},'a'.repeat(4097)),413);
 assert.equal(await request('POST'),200);
 assert.equal(await request('POST'),409);
});
