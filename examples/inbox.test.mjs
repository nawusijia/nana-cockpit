import test from 'node:test';
import assert from 'node:assert/strict';
import {syncInbox} from './inbox.mjs';

test('new versions raise a reminder only once, without changing review records',()=>{
 const inbox=[[]];
 const clip=Object.freeze({id:'a',title:'示例',version:1,count:24});
 assert.deepEqual(syncInbox(inbox,[[clip]]),['示例']);
 assert.deepEqual(syncInbox(inbox,[[clip]]),[]);
 assert.deepEqual(syncInbox(inbox,[[{...clip,version:2}]]),['示例']);
 assert.equal(inbox[0][0].unread,true);
});
