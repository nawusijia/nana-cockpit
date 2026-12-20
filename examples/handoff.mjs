// Teaching fixture only. All durations and offsets are synthetic, in microseconds.
import model from './public/cut-model.js';
import assert from 'node:assert/strict';

const pieces = Array.from({length:24}, (_, i) => ({
  i, offset:i*2_000_000, duration:2_000_000
}));
function accept(rows, approval) {
  if (!approval.ok) return [];
  if (approval.version !== rows.version) throw Error('版本已变更，需要重新确认');
  const state = model.initial(rows.clips);
  return model.resolve(rows.clips, state.edits);
}
const source = {version:2, clips:pieces};
assert.deepEqual(accept(source,{ok:false}),[]);
assert.throws(()=>accept(source,{ok:true,version:1}), /重新确认/);
const timeline = accept(source,{ok:true,version:2});
assert.deepEqual(timeline.map(c=>c.src), pieces.map(c=>c.i));
assert.equal(model.sum(timeline),48_000_000);
console.log('演示通过：未批准不导入，旧版本被拦截，确认后按序排入 24 个虚拟片段。');
