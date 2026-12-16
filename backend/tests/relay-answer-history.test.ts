import { test, expect } from 'bun:test';
import { mkdirSync,mkdtempSync,rmSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { RelayStore } from '../src/relay/store';
const q = {id:'color',question:'Pick',options:[{label:'Teal'},{label:'Amber'}]};
function fixture(){const base=resolve(import.meta.dir,'../../../temp/relay-tests');mkdirSync(base,{recursive:true});const root=mkdtempSync(join(base,'answers-'));return {root,store:new RelayStore(root)};}
const call={sessionId:'s',event:{type:'tool/call',seq:10,data:{turn:1,callId:'native-call',name:'ask_user_question',arguments:JSON.stringify({questions:[q]})}}};
const result=(label='Amber')=>({sessionId:'s',event:{type:'tool/result',seq:11,time:1797352887000,data:{turn:1,message:{role:'tool',source:{kind:'tool',callId:'native-call'},toolCallId:'native-call',content:[{type:'text',text:JSON.stringify({answers:[{id:q.id,selected:[label]}]})}]}}}});
function question(store:RelayStore){return store.add({harness:'deepseek',sessionId:'s',type:'questions.requested',payload:{relayId:'relay',contextThroughSeq:10},questions:[q],answerStatus:'pending'});}
test('accepted Relay answer persists once; duplicate submissions do not add bubbles or counters',async()=>{
 const {root,store}=fixture();try{
  const event=question(store), count=store.counters.deepseek;const signal=new AbortController();const pending=store.wait(event,signal.signal);
  expect(store.answer(event.id,{color:{selected:[0]}})).toBe(202);await pending;
  expect(store.answer(event.id,{color:{selected:[1]}})).toBe(409);expect(event.answerHistory).toHaveLength(1);
  expect(event.answerHistory![0]!.answers[0]!.selected).toEqual(['Teal']);
  store.settle('relay','dashboard');expect(event.answerHistory![0]!.status).toBe('resolved');
  expect(new RelayStore(root).history[0]!.answerHistory).toEqual(event.answerHistory);expect(store.counters.deepseek).toBe(count);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('native results require matching question/call identity and validated values; either arrival order yields one native receipt',()=>{
 for(const resultFirst of [false,true]){
  const {root,store}=fixture();try{
   const event=question(store);store.bindNativeQuestion(event,call);expect(event.nativeQuestion?.callId).toBe('native-call');
   store.observeDeepSeek(result('invented'));expect(event.answerHistory).toBeUndefined();
   const wrong=result();wrong.event.data.message.toolCallId='different';store.observeDeepSeek(wrong);expect(event.nativeAnswerResult).toBeUndefined();
   if(resultFirst)store.observeDeepSeek(result());
   store.settle('relay','desktop');if(!resultFirst)store.observeDeepSeek(result());store.observeDeepSeek(result());
   expect(event.answerHistory).toHaveLength(1);expect(event.answerHistory![0]!.source).toBe('native');expect(event.answerHistory![0]!.answers[0]!.selected).toEqual(['Amber']);
  }finally{rmSync(root,{recursive:true,force:true});}
 }
});
test('native winner supersedes accepted Relay attempt; restart does not claim ambiguous delivery succeeded',async()=>{
 const {root,store}=fixture();try{
  const event=question(store);store.bindNativeQuestion(event,call);const waiter=store.wait(event,new AbortController().signal);
  store.answer(event.id,{color:{selected:[0]}});await waiter;store.settle('relay','desktop');store.observeDeepSeek(result());store.publish();
  expect(event.answerHistory!.map(r=>r.status)).toEqual(['superseded','resolved']);
  const next=store.add({harness:'deepseek',sessionId:'other',type:'questions.requested',payload:{relayId:'next'},questions:[q],answerStatus:'pending'});
  const pending=store.wait(next,new AbortController().signal);store.answer(next.id,{color:{selected:[0]}});await pending;
  expect(new RelayStore(root).history.find(e=>e.id===next.id)!.answerHistory![0]!.status).toBe('uncertain');
 }finally{rmSync(root,{recursive:true,force:true});}
});
