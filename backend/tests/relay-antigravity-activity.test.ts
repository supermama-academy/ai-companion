import { test, expect } from 'bun:test';
import { present, activityKey } from '../src/relay/activity';
import type { RelayEvent } from '../src/relay/protocol';
const event=(type:string,payload:any):RelayEvent=>({id:crypto.randomUUID(),receivedAt:new Date().toISOString(),harness:'antigravity',sessionId:'native-session',type,payload});
test('Antigravity completion uses native invocation positions, not resetting executionNum',()=>{
 const stop1=present(event('Stop',{fullyIdle:true,terminationReason:'NO_TOOL_CALL',executionNum:0,lastUserInput:'same prompt'}),[event('PostInvocation',{lastUserInput:'same prompt',initialNumSteps:3,invocationNum:1})]);
 const stop2=present(event('Stop',{fullyIdle:true,terminationReason:'NO_TOOL_CALL',executionNum:0,lastUserInput:'same prompt'}),[event('PostInvocation',{lastUserInput:'same prompt',initialNumSteps:7,invocationNum:1})]);
 expect(stop1.kind).toBe('completed');expect(stop1.turnId).toBeUndefined();expect(activityKey(stop1)).not.toBe(activityKey(stop2));expect(activityKey(structuredClone(stop1))).toBe(activityKey(stop1));
});
test('Antigravity cancellation, failure and non-idle stops never become completed turns',()=>{
 for(const payload of [{fullyIdle:true,terminationReason:'USER_CANCELED'},{fullyIdle:true,terminationReason:'ERROR',error:'failed'},{fullyIdle:false,terminationReason:'NO_TOOL_CALL'}]){
  const e=event('Stop',payload);e.kind='completed';present(e,[]);expect(e.kind).toBeUndefined();expect(activityKey(e)).toBeUndefined();
 }
});
