import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { RelayStore } from '../src/relay/store';
import { answersOf, questionsOf } from '../src/relay/protocol';

const root = resolve(import.meta.dir, '../../../temp/relay-tests');
mkdirSync(root, { recursive: true });
const roots: string[] = [];
const setup = () => { const dir=mkdtempSync(join(root,'run-')); roots.push(dir); return {dir,store:new RelayStore(dir)}; };
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir,{recursive:true,force:true}); });
const questions = [{ id:'choice',question:'Which color?',options:[{label:'Jade'}] },{id:'custom',question:'A name?',options:[]}];
const valid = {choice:{selected:[0]},custom:{selected:[],custom:'Silver Birch'}};
test('native labels and write-in preserve question identities and reject malformed input', () => {
  expect(questionsOf(questions)).toEqual(questions);
  expect(answersOf(questions,valid)).toEqual([{id:'choice',selected:['Jade']},{id:'custom',selected:[],custom:'Silver Birch'}]);
  expect(answersOf(questions,{...valid,choice:{selected:[1]}})).toBeUndefined();
  expect(answersOf(questions,{...valid,choice:{selected:[0,0]}})).toBeUndefined();
  expect(answersOf(questions,{...valid,choice:{selected:[0],custom:'two'}})).toBeUndefined();
  expect(answersOf(questions,{...valid,extra:{selected:[]}})).toBeUndefined();
  expect(questionsOf([...questions,questions[0]])).toBeUndefined();
});
test('one native connection receives the first answer and rejects duplicates',async()=>{
  const {store}=setup(); const controller=new AbortController();
  const event=store.add({harness:'deepseek',sessionId:'native-session',type:'questions.requested',payload:{relayId:'native-request'},questions,answerStatus:'pending'});
  const original=store.wait(event,controller.signal);
  expect(store.answer(event.id,{...valid,choice:{selected:[99]}})).toBe(400);
  expect(event.answerStatus).toBe('pending');
  expect(store.answer(event.id,valid)).toBe(202);
  expect(store.answer(event.id,valid)).toBe(409);
  expect(await original).toEqual(answersOf(questions,valid));
  expect(event.answerStatus).toBe('submitted');
  expect(store.settle('native-request','dashboard')).toBe(204);
  expect(event.answerStatus).toBe('resolved');
  expect(store.settle('native-request','desktop')).toBe(409);
});
test('desktop win closes remote form and cancellation rejects late answers',async()=>{
  const {store}=setup();const controller=new AbortController();
  const event=store.add({harness:'deepseek',sessionId:'native-session',type:'questions.requested',payload:{relayId:'request'},questions,answerStatus:'pending'});
  const original=store.wait(event,controller.signal);
  expect(store.settle('request','desktop')).toBe(204);
  expect(await original).toBeUndefined();expect(event.answerStatus).toBe('answered-in-app');
  expect(event.note).toBeUndefined();
  expect(store.answer(event.id,valid)).toBe(409);
  const next=store.add({...event,id:undefined,receivedAt:undefined,payload:{relayId:'cancel'},answerStatus:'pending'} as any);
  const waiting=store.wait(next,controller.signal);controller.abort();
  expect(await waiting).toBeUndefined();expect(next.answerStatus).toBe('closed');expect(store.answer(next.id,valid)).toBe(409);
});
test('reload restores history and same-process pending request, restart closes disconnected forms',async()=>{
  const {dir,store}=setup();const event=store.add({harness:'deepseek',sessionId:'s',type:'questions.requested',payload:{relayId:'r'},questions,answerStatus:'pending'});
  const pending=store.wait(event,new AbortController().signal);
  expect(store.history.find(e=>e.id===event.id)?.answerStatus).toBe('pending');
  const restarted=new RelayStore(dir);
  expect(restarted.history[0]?.answerStatus).toBe('closed');
  expect(restarted.answer(event.id,valid)).toBe(409);
  store.release();expect(await pending).toBeUndefined();
});

test('a native winner overrides a submitted remote answer before native confirmation',async()=>{
  const {store}=setup();
  const event=store.add({harness:'deepseek',sessionId:'race',type:'questions.requested',payload:{relayId:'race'},questions,answerStatus:'pending'});
  const original=store.wait(event,new AbortController().signal);
  const submissions=await Promise.all([Promise.resolve().then(()=>store.answer(event.id,valid)),Promise.resolve().then(()=>store.answer(event.id,valid))]);
  expect(submissions).toEqual([202,409]);
  expect(await original).toEqual(answersOf(questions,valid));
  expect(store.settle('race','desktop')).toBe(204);
  expect(event.answerStatus).toBe('answered-in-app');
  expect(store.settle('race','dashboard')).toBe(409);
});
