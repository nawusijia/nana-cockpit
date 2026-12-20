const test=require('node:test'),assert=require('node:assert/strict'),m=require('../public/cut-model.js');
const rows=[{i:0,offset:0,duration:5000000},{i:1,offset:5000000,duration:11540000}];
const origin=m.initial(rows,[{i:1,text:'强调',at:500000,length:1000000}]);
const edit=(s,i,op,value)=>m.transform(s,i,op,value,24);
test('split preserves sequential source ranges and clips crossing captions',()=>{
 const state=edit({...origin,at:6000000},1,'split');
 assert.equal(m.sum(state.edits),16540000);
 assert.deepEqual(state.edits.slice(1).map(x=>x.offset),[5000000,6000000]);
 assert.deepEqual(state.titles.map(t=>[t.i,t.at,t.length]),[[1,500000,500000],[2,0,500000]]);
 assert.equal(origin.edits.length,2);
 assert.throws(()=>edit(origin,0,'split'));
});
test('copy and reorder keep instance-local titles, deletion closes the gap',()=>{
 let s=edit(origin,1,'duplicate');
 s=edit(s,2,'move',0);
 assert.deepEqual(s.titles.map(x=>x.i),[0,2]);
 s=edit(s,1,'remove');
 assert.deepEqual(m.resolve(rows,s.edits).map(c=>c.time),[0,11540000]);
 assert.deepEqual(s.titles.map(x=>x.i),[0,1])
});
test('trim handles clamp to the approval and retain at least one frame',()=>{
 const e=origin.edits[1];
 const v=m.trim(e,rows[1],'left',1000000,24);
 const s=edit(origin,1,'trim',v);
 assert.equal(s.titles[0].length,500000);
 assert.equal(s.titles[0].at,0);
 assert.equal(m.trim(v,rows[1],'left',-4000000,24).offset,e.offset);
 assert.equal(m.trim(v,rows[1],'right',-50000000,24).duration,41667);
 assert.throws(()=>m.resolve(rows,[{...e,offset:0}]));
});
test('remove left and right at playhead match split ranges',()=>{
 const s={...origin,at:7000000};
 assert.equal(edit(s,1,'left').edits[1].offset,7000000);
 assert.equal(edit(s,1,'right').edits[1].duration,2000000)
});
