import {test,expect} from 'bun:test';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {RelayStore} from '../src/relay/store';
test('important questions, answer receipts and completions survive raw traffic and restore once',()=>{
 const base=resolve(import.meta.dir,'../../../temp/companion-tests');mkdirSync(base,{recursive:true});const root=mkdtempSync(join(base,'retained-'));
 try{
  const store=new RelayStore(root);
  const q=store.add({harness:'deepseek',sessionId:'native-session',type:'questions.requested',payload:{},kind:'question',questions:[{id:'q',question:'Pick',options:[{label:'Amber'}]}],answerStatus:'resolved',answerHistory:[{id:'receipt',source:'relay',status:'resolved',createdAt:new Date().toISOString(),answers:[{id:'q',selected:['Amber']}]}]});
  const done=store.add({harness:'deepseek',sessionId:'native-session',type:'turn/end',payload:{},kind:'completed',message:'Amber'});
  for(let i=0;i<240;i++)store.add({harness:'deepseek',sessionId:'native-session',type:'tool/chatter',payload:{n:i}});
  expect(store.history.some(e=>e.id===q.id)).toBe(true);expect(store.history.some(e=>e.id===done.id)).toBe(true);expect(store.history.filter(e=>!e.kind)).toHaveLength(200);
  const restored=new RelayStore(root);expect(restored.history.find(e=>e.id===q.id)?.answerHistory?.[0]?.status).toBe('resolved');expect(restored.history.filter(e=>e.id===done.id)).toHaveLength(1);
 }finally{rmSync(root,{recursive:true,force:true});}
});
