import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RelayStore } from '../src/relay/store';
import { RelayController } from '../src/relay/controller';
const base = resolve(import.meta.dir, '../../../temp/relay-tests'); mkdirSync(base, { recursive: true });

test('controller accepts one durable answer; original turn readback and native Stop are both required', async () => {
  const root = mkdtempSync(join(base, 'controller-')), store = new RelayStore(root);
  const calls: string[][] = [];
  const control = new RelayController(root, store, '/fixture/connection.json', async args => { calls.push(args); return 'queued'; });
  try {
    control.configure(crypto.randomUUID());
    const sync = store.add({ harness:'codex', sessionId:'target', type:'PreToolUse', payload:{turn_id:'sync-turn',tool_use_id:'sync-call',tool_name:'request_user_input'}, questions:[{id:'q',question:'Blocking?'}] });
    control.observe(sync); expect(sync.answerStatus).toBeUndefined();
    const event = store.add({ harness:'codex', sessionId:'target', type:'PreToolUse', payload:{turn_id:'turn',tool_use_id:'call',tool_name:'request_user_input_async'}, questions:[{id:'q',question:'Color?',options:[{label:'Jade'}]}] });
    control.observe(event);
    expect(await control.answer(event,{q:{selected:[9]}})).toBe(400);
    expect(await control.answer(event,{q:{selected:[0]}})).toBe(202);
    expect(await control.answer(event,{q:{selected:[0]}})).toBe(409);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain('--resume');
    const id = control.jobs[0]!.id;
    expect(control.operate(id,'claim',{sessionId:'target',turnId:'other',questionId:'call',active:true}).status).toBe(409);
    expect(control.operate(id,'claim',{sessionId:'target',turnId:'turn',questionId:'call',active:true}).status).toBe(200);
    expect(control.operate(id,'claim',{sessionId:'target',turnId:'turn',questionId:'call',active:true}).status).toBe(409);
    expect(control.operate(id,'sent',{}).status).toBe(200);
    const proof = {sessionId:'target',turnId:'turn',continued:true,response:'Jade.'};
    expect(control.operate(id,'complete',proof).status).toBe(409);
    store.add({harness:'codex',sessionId:'target',type:'Stop',payload:{turn_id:'turn'}});
    expect(control.operate(id,'complete',{...proof,response:'Amber.'}).status).toBe(409);
    expect(control.operate(id,'complete',proof).status).toBe(200);
    expect(event.answerStatus).toBe('resolved');
    expect(control.operate(id,'sent',{}).status).toBe(409);
    expect(new RelayController(root,store,'/fixture').jobs[0]!.status).toBe('completed');
    const next = store.add({harness:'codex',sessionId:'target',type:'PreToolUse',payload:{turn_id:'next',tool_use_id:'next-call',tool_name:'request_user_input_async'},questions:[{id:'q',question:'Next?'}]});
    control.observe(next); store.release('codex'); expect(next.answerStatus).toBe('closed');
    expect(await control.answer(next,{q:{selected:[],custom:'Late'}})).toBe(409);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('ended targets cannot be claimed and restart does not automatically replay ambiguous jobs', async () => {
  const root = mkdtempSync(join(base, 'controller-')), store = new RelayStore(root);
  const control = new RelayController(root,store,'/fixture',async()=> 'queued');
  try {
    control.configure(crypto.randomUUID());
    const event = store.add({harness:'codex',sessionId:'s',type:'PreToolUse',payload:{turn_id:'t',tool_use_id:'c',tool_name:'request_user_input_async'},questions:[{id:'q',question:'Name?'}]});
    control.observe(event);
    await control.answer(event,{q:{selected:[],custom:'Willow'}});
    const id = control.jobs[0]!.id;
    expect(new RelayController(root,store,'/fixture').jobs[0]!.status).toBe('uncertain');
    const stop = store.add({harness:'codex',sessionId:'s',type:'Stop',payload:{turn_id:'t'}}); control.observe(stop);
    expect(control.operate(id,'claim',{sessionId:'s',turnId:'t',questionId:'c',active:true}).status).toBe(409);
    expect(new RelayController(root,store,'/fixture').jobs[0]!.status).toBe('stale');
    expect(control.operate(id,'stale',{note:'Target completed before delivery.'}).status).toBe(409);
    expect(event.answerStatus).toBe('closed');
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('a previous process SessionEnd does not block a resumed question, but a later SessionEnd does', async () => {
  const root = mkdtempSync(join(base, 'controller-resume-')), store = new RelayStore(root);
  const control = new RelayController(root,store,'/fixture',async()=> 'queued');
  try {
    control.configure(crypto.randomUUID());
    store.add({harness:'codex',sessionId:'resumed',type:'SessionEnd',payload:{}}).receivedAt='2026-12-15T10:00:00Z';
    const event = store.add({harness:'codex',sessionId:'resumed',type:'PreToolUse',payload:{turn_id:'new-turn',tool_use_id:'new-call',tool_name:'request_user_input_async'},questions:[{id:'q',question:'Pick?',options:[{label:'Amber'}]}]});
    event.receivedAt='2026-12-16T10:00:00Z';
    control.observe(event); await control.answer(event,{q:{selected:[0]}});
    expect(control.operate(control.jobs[0]!.id,'claim',{sessionId:'resumed',turnId:'new-turn',questionId:'new-call',active:true}).status).toBe(200);
    const next = store.add({harness:'codex',sessionId:'resumed',type:'PreToolUse',payload:{turn_id:'next-turn',tool_use_id:'next-call',tool_name:'request_user_input_async'},questions:[{id:'q',question:'Next?'}]});
    next.receivedAt='2026-12-16T10:01:00Z';
    control.observe(next); await control.answer(next,{q:{selected:[],custom:'Quartz'}});
    store.add({harness:'codex',sessionId:'resumed',type:'SessionEnd',payload:{}}).receivedAt='2026-12-16T10:02:00Z';
    expect(control.operate(control.jobs[1]!.id,'claim',{sessionId:'resumed',turnId:'next-turn',questionId:'next-call',active:true}).status).toBe(409);
  } finally { rmSync(root,{recursive:true,force:true}); }
});
