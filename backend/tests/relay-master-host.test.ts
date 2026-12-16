import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import source from '../src/relay/artifacts/master-host.txt' with { type:'text' };
const { installMaster } = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const cleanup: Array<()=>Promise<void>> = [];
afterEach(async()=>{for(const dispose of cleanup.splice(0).reverse())await dispose()});
async function fixture(images=true, enabled=true, missing=false) {
 const parent=resolve(import.meta.dir,'../../../temp');mkdirSync(parent,{recursive:true});const root=mkdtempSync(join(parent,'master-host-test-'));
 const connection=join(root,'connection.json'),token='b'.repeat(64);
 if(missing)writeFileSync(join(root,'master-host.json'),JSON.stringify({sessionId:'session-missing',jobs:{}}));
 const callbacks=Bun.serve({hostname:'127.0.0.1',port:0,fetch:()=>Response.json({ok:true})});
 writeFileSync(connection,JSON.stringify({port:callbacks.port,token,enabled:{deepseek:true}}));
 const effects:any[]=[],prompts:any[]=[];let finish!:()=>void;let creations=0;
 const idle=new Promise<void>(r=>{finish=r});
 const agent={cancel:()=>finish(),model:{current:()=>({provider:'configured',model:'default'})},whenIdle:()=>idle};
 const ctx:any={effect(fn:any){const d=fn();if(d)effects.push(d)},inject(_names:any,fn:any){if(enabled)fn({computerUse:{providerName:'native'},effect:ctx.effect})},
 llm:{resolveModelInfo:async()=>({inputModalities:images?['text','image']:['text']})},
 sessionController:{create:async()=>{creations++;return {sessionId:'session-master'}},rename:async()=>{},resolveAgent:async(id:string)=>{if(id==='session-missing')throw Error('not restorable');return {agent}},prompt:async(x:any)=>{prompts.push(x);return {accepted:true}},cancel:()=>finish()}};
 await installMaster(ctx,connection);const endpoint=JSON.parse(readFileSync(join(root,'master-endpoint.json'),'utf8'));
 cleanup.push(async()=>{finish();for(const effect of effects.reverse())await effect();callbacks.stop(true);rmSync(root,{recursive:true,force:true})});
 const post=async(path:string,body:any={},auth=token,generation=endpoint.generation)=>fetch(`http://127.0.0.1:${endpoint.port}/master/${path}`,{method:'POST',headers:{Authorization:'Bearer '+auth,'Content-Type':'application/json','X-Relay-Generation':generation},body:JSON.stringify(body)});
 return {post,prompts,created:()=>creations,root,finish};
}
const job=()=>({jobId:crypto.randomUUID(),prompt:'Test-only master instructions',deadline:new Date(Date.now()+180000).toISOString()});
test('Host endpoint requires bearer and process generation, and rejects arbitrary commands',async()=>{const f=await fixture();expect((await f.post('status',{},'wrong')).status).toBe(401);expect((await f.post('status',{},undefined,crypto.randomUUID())).status).toBe(401);expect((await f.post('arbitrary-command')).status).toBe(404);expect(f.prompts).toHaveLength(0)});
test('Computer Use off and non-image model reject before prompt admission',async()=>{const off=await fixture(true,false);expect((await off.post('dispatch',job())).status).toBe(503);expect(off.prompts).toHaveLength(0);const text=await fixture(false);expect((await text.post('dispatch',job())).status).toBe(503);expect(text.prompts).toHaveLength(0)});
test('Host creates and names one master, deduplicates jobs and admits one desktop job',async()=>{const f=await fixture();const j=job();const r=await f.post('dispatch',j);expect(r.status).toBe(202);expect((await r.json()).sessionId).toBe('session-master');expect(f.prompts).toHaveLength(1);expect(f.prompts[0].requestId).toBe(j.jobId);expect((await f.post('dispatch',j)).status).toBe(409);expect((await f.post('dispatch',job())).status).toBe(409);expect(f.created()).toBe(1);expect(f.prompts).toHaveLength(1)});
test('expired request never starts a model and cancel cannot name an arbitrary session',async()=>{const f=await fixture();expect((await f.post('dispatch',{...job(),deadline:new Date(Date.now()-1).toISOString()})).status).toBe(400);expect((await f.post('cancel',{sessionId:'other'})).status).toBe(400);expect(f.prompts).toHaveLength(0)});

test('an unrestorable persisted master is replaced using public create and rename',async()=>{const f=await fixture(true,true,true);const r=await f.post('dispatch',job());expect(r.status).toBe(202);expect((await r.json()).sessionId).toBe('session-master');expect(f.created()).toBe(1);expect(f.prompts).toHaveLength(1)});
