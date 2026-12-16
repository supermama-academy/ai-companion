import { test,expect } from 'bun:test';
import { mkdtempSync,mkdirSync,rmSync } from 'node:fs';
import { resolve,join } from 'node:path';
import { CompanionConnections } from '../src/relay/connections';
import { RelayDevices } from '../src/relay/devices';
const device='00000000-0000-4000-8000-000000000001';
test('SSE verifies ownership, acknowledges presence, resumes without replay alerts, and dismisses closed questions',async()=>{
 const base=resolve(import.meta.dir,'../../../temp/companion-tests');mkdirSync(base,{recursive:true});const root=mkdtempSync(join(base,'connection-'));
 const devices=new RelayDevices(root,()=>{});
 const snapshot:any={version:1,companion:{id:device,name:'Mac'},harnesses:[{id:'deepseek',name:'DeepSeek'}],history:[]};
 const connections=new CompanionConnections(root,()=>snapshot,devices);
 const req=(path:string,method='GET',body?:any,owner='alice')=>new Request('https://host/api/v1/companion'+path,{method,headers:{'Tailscale-User-Login':owner,'Content-Type':'application/json'},...(body&&{body:JSON.stringify(body)})});
 const frame=async(reader:ReadableStreamDefaultReader<Uint8Array>)=>JSON.parse(new TextDecoder().decode((await reader.read()).value).trim().slice(6));
 try{
  expect((await connections.handle(req('/events?deviceId='+device+'&features=relay')))!.status).toBe(403);
  expect((await connections.handle(req('/devices/register','POST',{id:device,name:'Android',platform:'android',appId:'relay'})))!.status).toBe(200);
  const response=(await connections.handle(req('/events?deviceId='+device+'&features=relay')))!;const reader=response.body!.getReader();const initial=await frame(reader);
  expect(initial.type).toBe('snapshot');expect(devices.list()[0]!.online).toBe(false);
  expect((await connections.handle(req('/connections/'+initial.connectionId+'/ack','POST',{cursor:initial.cursor},'bob')))!.status).toBe(409);
  expect((await connections.handle(req('/connections/'+initial.connectionId+'/ack','POST',{cursor:initial.cursor})))!.status).toBe(200);expect(devices.list()[0]!.online).toBe(true);
  snapshot.history=[{id:'question',sessionId:'native-session',harness:'deepseek',kind:'question',answerStatus:'pending',questions:[{question:'Which color?'}]}];connections.changed();const question=await frame(reader);
  expect(question.notifications[0]).toMatchObject({action:'show',feature:'relay',key:'question',target:{harness:'deepseek',eventId:'question',sessionId:'native-session'}});
  snapshot.history[0].context={workspace:'native'};connections.changed();expect((await frame(reader)).notifications).toEqual([]);
  snapshot.history[0].answerStatus='resolved';connections.changed();expect((await frame(reader)).notifications[0].action).toBe('dismiss');
  await reader.cancel();expect(devices.list()[0]!.online).toBe(false);
  const replay=(await connections.handle(req('/events?deviceId='+device+'&features=relay&cursor='+initial.cursor)))!.body!.getReader();
  expect((await frame(replay)).notifications[0].action).toBe('dismiss');await replay.cancel();
  const unavailable=(await connections.handle(req('/events?deviceId='+device+'&features=relay&cursor=999999')))!.body!.getReader();expect((await frame(unavailable)).type).toBe('reset');await unavailable.cancel();
 }finally{connections.stop();rmSync(root,{recursive:true,force:true});}
});
