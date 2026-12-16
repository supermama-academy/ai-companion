import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { RelayMaster, nativeResultMatches } from '../src/relay/master';
import { RelayStore } from '../src/relay/store';
const roots: string[] = [], masters: RelayMaster[] = [];
afterEach(() => { masters.splice(0).forEach(m => m.release()); roots.splice(0).forEach(p => rmSync(p,{recursive:true,force:true})); });
function setup(response?: (url: any, init: any) => Promise<Response>) {
  const parent=resolve(import.meta.dir,'../../../temp');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'master-test-'));roots.push(root);
  const connection=join(root,'connection.json');writeFileSync(connection,JSON.stringify({port:38888,token:'a'.repeat(64)}));
  writeFileSync(join(root,'master-endpoint.json'),JSON.stringify({port:19001,pid:123,generation:crypto.randomUUID()}));
  const store=new RelayStore(root);
  const master=new RelayMaster(root,store,connection,(response || (async()=>Response.json({sessionId:'session-master'},{status:202}))) as typeof fetch);masters.push(master);
  const sessionId=crypto.randomUUID();master.configure({enabled:true,testSessionId:sessionId});
  const q=store.add({harness:'antigravity',sessionId,type:'PreToolUse',payload:{conversationId:sessionId,stepIdx:2,cwd:'/workspace',toolCall:{id:'call-native',name:'ask_question'}},questions:[{id:'0',question:'Color?',options:[{label:'Jade'},{label:'Amber'}]},{id:'1',question:'Label?'}]});master.observe(q);store.publish();
  return {root,store,master,q,answers:{'0':{selected:[1]},'1':{selected:[],custom:'Cedar 41'}}};
}
const settle=()=>new Promise(r=>setTimeout(r,0));
test('only explicitly armed test session gets forms before native proof',()=>{const {master,store,q}=setup();expect(q.answerDelivery).toBe('computer-use');expect(master.verified).toBe(false);const {id,receivedAt,...input}=q;const other=store.add({...input,sessionId:crypto.randomUUID(),answerStatus:undefined,answerDelivery:undefined});master.observe(other);expect(other.answerDelivery).toBeUndefined();});
test('missing answers and duplicate requests do not dispatch twice',async()=>{let count=0;const {master,q,answers}=setup(async()=>{count++;return Response.json({sessionId:'session-master'},{status:202})});expect(await master.answer(q,{'0':{selected:[0]}})).toBe(400);expect(await master.answer(q,answers)).toBe(202);expect(await master.answer(q,answers)).toBe(409);await settle();expect(count).toBe(1);expect(q.answerStatus).toBe('queued');});
test('wrong session and skipped checkpoints are refused; callback alone cannot resolve',async()=>{const {master,q,answers}=setup();await master.answer(q,answers);const j=master.jobs[0]!;expect(master.operate(j.id,'claim',{sessionId:'wrong',callId:j.callId,stepIdx:2,matched:true}).status).toBe(409);expect(master.operate(j.id,'sent',{dialogClosed:true}).status).toBe(409);expect(master.operate(j.id,'claim',{sessionId:j.sessionId,callId:j.callId,stepIdx:2,matched:true}).status).toBe(200);expect(master.operate(j.id,'submitting',{}).status).toBe(200);expect(master.operate(j.id,'sent',{dialogClosed:true}).status).toBe(200);expect(q.answerStatus).toBe('submitted');expect(master.verify(j.id)).toBe(409);});
test('only exact native PostToolUse resolves, then actual Stop permits delayed proof',async()=>{const {master,store,q,answers}=setup();q.receivedAt=new Date(Date.now()-311000).toISOString();await master.answer(q,answers);await settle();const j=master.jobs[0]!;master.operate(j.id,'claim',{sessionId:j.sessionId,callId:j.callId,stepIdx:2,matched:true});master.operate(j.id,'submitting',{});
const result=(id:string,stepIdx=2)=>store.add({harness:'antigravity',sessionId:q.sessionId,type:'PostToolUse',payload:{stepIdx,toolCall:{id,name:'ask_question'},result:'A1: Amber\nA2: Cedar 41'}});
master.observe(result('other'));expect(j.stage).toBe('submitting');master.observe(result(j.callId,9));expect(j.stage).toBe('submitting');master.observe(result(j.callId));expect(q.answerStatus).toBe('resolved');expect(master.operate(j.id,'sent',{dialogClosed:true}).status).toBe(200);expect(j.stage).toBe('resolved');expect(master.verify(j.id)).toBe(409);
master.observe(store.add({harness:'antigravity',sessionId:q.sessionId,type:'Stop',payload:{fullyIdle:true,terminationReason:'NO_TOOL_CALL',error:''}}));expect(master.verify(j.id)).toBe(200);expect(master.verified).toBe(true);expect(q.answerHistory?.[0]?.status).toBe('resolved');});
test('native winner and canceled turn retire a request without further input',async()=>{const {master,store,q,answers}=setup();await master.answer(q,answers);const j=master.jobs[0]!;master.observe(store.add({harness:'antigravity',sessionId:q.sessionId,type:'PostToolUse',payload:{stepIdx:2,toolCall:{id:j.callId,name:'ask_question'},result:'A1: Jade\nA2: Native'}}));expect(q.answerStatus).toBe('answered-in-app');expect(master.operate(j.id,'claim',{sessionId:j.sessionId,callId:j.callId,stepIdx:2,matched:true}).status).toBe(409);expect(q.answerHistory?.[0]?.status).toBe('superseded');});
test('definite unavailable returns pending; ambiguous dispatch and restart never replay',async()=>{const {master,root,store,q,answers}=setup(async()=>{throw Error('lost connection')});await master.answer(q,answers);await settle();expect(master.jobs[0]?.stage).toBe('uncertain');expect(await master.answer(q,answers)).toBe(409);const restored=new RelayMaster(root,store,join(root,'connection.json'));masters.push(restored);expect(restored.jobs[0]?.stage).toBe('uncertain');});
test('three-minute expired job refuses late claims without sending input',async()=>{const {master,q,answers}=setup();await master.answer(q,answers);const j=master.jobs[0]!;j.deadline=new Date(Date.now()-1).toISOString();expect(master.operate(j.id,'claim',{sessionId:j.sessionId,callId:j.callId,stepIdx:2,matched:true}).status).toBe(409);});
test('503 before admission permits retry and disable closes active form',async()=>{const {master,q,answers}=setup(async()=>Response.json({error:'Computer Use off'},{status:503}));await master.answer(q,answers);await settle();expect(master.jobs[0]?.stage).toBe('blocked');expect(q.answerStatus).toBe('pending');expect(await master.answer(q,answers)).toBe(202);master.configure({enabled:false});expect(q.answerStatus).toBe('closed');});

test('native confirmation matches complete numbered answers, never coincidental substrings',()=>{const answers=[{id:'q',selected:['Amber']}];expect(nativeResultMatches('A1: Amber',answers)).toBe(true);expect(nativeResultMatches('A1: Not Amber; Jade',answers)).toBe(false);expect(nativeResultMatches('Somewhere Amber',answers)).toBe(false)});
test('native cancellation closes queued form and fences later submission callbacks',async()=>{const {master,store,q,answers}=setup();await master.answer(q,answers);const j=master.jobs[0]!;master.observe(store.add({harness:'antigravity',sessionId:q.sessionId,type:'Stop',payload:{fullyIdle:true,terminationReason:'USER_CANCELED'}}));expect(q.answerStatus).toBe('closed');expect(master.operate(j.id,'claim',{sessionId:j.sessionId,callId:j.callId,stepIdx:2,matched:true}).status).toBe(409)});

test('explicit test arming can expose a recent observed question, but never a native-settled one',()=>{const {master,store}=setup();const sid=crypto.randomUUID();const q=store.add({harness:'antigravity',sessionId:sid,type:'PreToolUse',payload:{stepIdx:2,toolCall:{id:'late',name:'ask_question'}},questions:[{id:'0',question:'Late?'}]});master.configure({enabled:true,testSessionId:sid});expect(q.answerStatus).toBe('pending');q.answerStatus=undefined;store.add({harness:'antigravity',sessionId:sid,type:'PostToolUse',payload:{stepIdx:2,toolCall:{id:'late',name:'ask_question'},result:'A1: Native'}});master.configure({enabled:true,testSessionId:sid});expect(q.answerStatus).toBeUndefined()});

test('refused socket before admission remains retryable without automatic replay',async()=>{let calls=0;const {master,q,answers}=setup(async()=>{calls++;throw Object.assign(Error('refused'),{code:'ECONNREFUSED'})});await master.answer(q,answers);await settle();expect(master.jobs[0]?.stage).toBe('blocked');expect(q.answerStatus).toBe('pending');expect(calls).toBe(1);expect(await master.answer(q,answers)).toBe(202);await settle();expect(calls).toBe(2)});

function codexSetup() {
 const f=setup();const sid=crypto.randomUUID();f.master.configure({harness:'codex',enabled:true,testSessionId:sid});
 const q=f.store.add({harness:'codex',sessionId:sid,type:'PreToolUse',payload:{turn_id:'codex-turn',tool_use_id:'codex-call',tool_name:'request_user_input_async',cwd:'/workspace'},questions:[{id:'color',question:'Which color?',options:[{label:'Jade'},{label:'Amber'}]},{id:'label',question:'Which label?'}]});f.master.observe(q);f.store.publish();
 return {...f,q,answers:{color:{selected:[1]},label:{selected:[],custom:'Cedar 41'}}};
}
test('Codex master is independently gated and requires the exact visible dialog/turn before input',async()=>{
 const {master,q,answers}=codexSetup();expect(q.answerDelivery).toBe('computer-use');expect(master.available('codex')).toBe(false);await master.answer(q,answers);await settle();const j=master.jobs.at(-1)!;
 const read=master.operate(j.id,'read',{}).body as any;expect(read.application).toBe('com.openai.codex');expect(read.harness).toBe('codex');
 const identity={sessionId:j.sessionId,turnId:j.turnId,callId:j.callId,matched:true};
 expect(master.operate(j.id,'claim',identity).status).toBe(409);
 expect(master.operate(j.id,'claim',{...identity,turnId:'different',dialogVisible:true}).status).toBe(409);
 expect(master.operate(j.id,'claim',{...identity,dialogVisible:true}).status).toBe(200);
 expect(await master.answer(q,answers)).toBe(409);
});
test('Codex sent is separate from confirmation; only matching turn Stop with all answer values resolves',async()=>{
 const {master,store,q,answers}=codexSetup();q.receivedAt=new Date(Date.now()-311000).toISOString();await master.answer(q,answers);await settle();const j=master.jobs.at(-1)!;
 master.operate(j.id,'claim',{sessionId:j.sessionId,turnId:j.turnId,callId:j.callId,matched:true,dialogVisible:true});master.operate(j.id,'submitting',{});master.operate(j.id,'sent',{dialogClosed:true});expect(q.answerStatus).toBe('submitted');expect(master.verify(j.id)).toBe(409);
 master.observe(store.add({harness:'codex',sessionId:q.sessionId,type:'Stop',payload:{turn_id:'other-turn',last_assistant_message:'Amber; Cedar 41'}}));expect(j.stage).toBe('sent');
 master.observe(store.add({harness:'codex',sessionId:crypto.randomUUID(),type:'Stop',payload:{turn_id:j.turnId,last_assistant_message:'Amber; Cedar 41'}}));expect(j.stage).toBe('sent');
 master.observe(store.add({harness:'codex',sessionId:q.sessionId,type:'Stop',payload:{turn_id:j.turnId,last_assistant_message:'Amber; Cedar 41'}}));expect(j.stage).toBe('resolved');expect(q.answerStatus).toBe('resolved');expect(j.completed).toBe(true);expect(master.verify(j.id)).toBe(200);expect(master.available('codex')).toBe(true);expect(master.available('antigravity')).toBe(false);
});
test('Codex turn ending before claim closes the form and cancels further input',async()=>{
 const {master,store,q,answers}=codexSetup();await master.answer(q,answers);await settle();const j=master.jobs.at(-1)!;
 master.observe(store.add({harness:'codex',sessionId:q.sessionId,type:'Stop',payload:{turn_id:j.turnId,last_assistant_message:'Canceled'}}));expect(q.answerStatus).toBe('closed');expect(j.stage).toBe('stale');expect(master.operate(j.id,'claim',{sessionId:j.sessionId,turnId:j.turnId,callId:j.callId,matched:true,dialogVisible:true}).status).toBe(409);
});
test('Codex completion without all answer values cannot claim resolved delivery',async()=>{
 const {master,store,q,answers}=codexSetup();await master.answer(q,answers);await settle();const j=master.jobs.at(-1)!;
 master.operate(j.id,'claim',{sessionId:j.sessionId,turnId:j.turnId,callId:j.callId,matched:true,dialogVisible:true});master.operate(j.id,'submitting',{});
 master.observe(store.add({harness:'codex',sessionId:q.sessionId,type:'Stop',payload:{turn_id:j.turnId,last_assistant_message:'Amber'}}));expect(j.stage).toBe('uncertain');expect(q.answerStatus).toBe('closed');expect(await master.answer(q,answers)).toBe(409);
});

test('Codex radio auto-submit is armed atomically by claim, without relying on a later Send button',async()=>{
 const {master,store,q,answers}=codexSetup();await master.answer(q,answers);await settle();const j=master.jobs.at(-1)!;
 expect(master.operate(j.id,'claim',{sessionId:j.sessionId,turnId:j.turnId,callId:j.callId,matched:true,dialogVisible:true}).status).toBe(200);expect(j.stage).toBe('submitting');
 expect(master.operate(j.id,'submitting',{}).status).toBe(200);expect(master.operate(j.id,'submitting',{}).status).toBe(200);
 master.observe(store.add({harness:'codex',sessionId:q.sessionId,type:'Stop',payload:{turn_id:j.turnId,last_assistant_message:'Amber; Cedar 41'}}));expect(q.answerStatus).toBe('resolved');expect(j.stage).toBe('resolved');expect(master.operate(j.id,'sent',{dialogClosed:true}).status).toBe(200);
});
