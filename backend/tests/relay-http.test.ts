import { test, expect } from 'bun:test';
import { mkdtempSync,mkdirSync,rmSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { RelayRuntime } from '../src/relay';

test('bearer ingress, native answer result, cancellation and duplicate rejection',async()=>{
 const base=resolve(import.meta.dir,'../../../temp/relay-tests');mkdirSync(base,{recursive:true});
 const root=mkdtempSync(join(base,'http-'));const relay=new RelayRuntime(root,38000);
 relay.integrations.state.enabled.deepseek=true;
 const controller=new AbortController();
 const payload={sessionId:'original',relayId:crypto.randomUUID(),questions:[{id:'q',question:'Pick',options:[{label:'Jade'}]}]};
 const request=(path:string,body:any,token='')=>new Request('http://127.0.0.1/api/v1/relay-admin'+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:token},body:JSON.stringify(body),signal:controller.signal});
 try {
  expect((await relay.admin(request('/ingress/deepseek/questions',payload,'bad'))).status).toBe(401);
  const native=relay.admin(request('/ingress/deepseek/questions',payload,'Bearer '+relay.integrations.state.token));
  await new Promise(resolve=>setTimeout(resolve,5));
  const card=relay.store.history[0]!;expect(card.sessionId).toBe('original');
  const url='https://fixture.ts.net/api/v1/relay/requests/'+card.id+'/answers';
  const answer=()=>new Request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers:{q:{selected:[0]}}})});
  expect((await relay.remote(answer())).status).toBe(202);
  expect(await (await native).json()).toEqual({answers:[{id:'q',selected:['Jade']}]});
  expect((await relay.remote(answer())).status).toBe(409);
  const next=relay.admin(request('/ingress/deepseek/questions',{...payload,relayId:crypto.randomUUID()},'Bearer '+relay.integrations.state.token));
  await new Promise(resolve=>setTimeout(resolve,5));controller.abort();
  expect((await next).status).toBe(409);
 } finally {relay.stop();rmSync(root,{recursive:true,force:true});}
});
