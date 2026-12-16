import type { RelayEvent } from './protocol';
import { object } from './protocol';

const eventData = (event: RelayEvent): Record<string, any> => object(event.payload.event) && object(event.payload.event.data) ? event.payload.event.data : {};

export function textOf(event: RelayEvent): string {
  if (typeof event.payload.last_assistant_message === 'string') return event.payload.last_assistant_message;
  const content = eventData(event).message?.content;
  return Array.isArray(content) ? content.filter((b: any) => b.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n') : '';
}

/** Only an actual terminal event can produce a completion card. */
export function present(event: RelayEvent, history: RelayEvent[]) {
  const data = eventData(event);
  const turnId = event.payload.turn_id ?? event.payload.stepIdx ?? (object(data) ? data.turn : undefined);
  if (typeof turnId === 'string' || typeof turnId === 'number') event.turnId = turnId;
  if (event.harness === 'antigravity' && event.type === 'Stop') {
    if (event.payload.fullyIdle !== true || event.payload.terminationReason !== 'NO_TOOL_CALL' || event.payload.error) { delete event.kind; return event; }
    const invocation = history.find(e => e.harness === event.harness && e.sessionId === event.sessionId && e.type === 'PostInvocation' &&
      e.payload.lastUserInput === event.payload.lastUserInput && Number.isSafeInteger(e.payload.initialNumSteps) && Number.isSafeInteger(e.payload.invocationNum));
    if (!event.nativeCompletion && invocation) event.nativeCompletion = { initialNumSteps: invocation.payload.initialNumSteps as number, invocationNum: invocation.payload.invocationNum as number };
  }
  if (event.questions?.length) event.kind = 'question';
  else if (event.type === 'Stop' || (event.type === 'turn/end' && data?.reason?.kind === 'completed')) {
    event.kind = 'completed';
    const message = event.type === 'Stop' ? textOf(event) : textOf(history.find(e => e.harness === event.harness && e.sessionId === event.sessionId && e.type === 'assistant/message' && eventData(e).turn === turnId) ?? event);
    if (message) event.message = message;
  }
  if (event.kind === 'question' && event.harness === 'deepseek') event.answerDelivery = 'native';
  return event;
}

export function activityKey(event: RelayEvent) {
  if (!event.kind) return;
  if (event.harness === 'antigravity' && event.kind === 'completed' && event.nativeCompletion) return `antigravity:${event.sessionId}:completed:${event.nativeCompletion.initialNumSteps}:${event.nativeCompletion.invocationNum}`;
  const nativeId = event.kind === 'completed' ? event.turnId : event.payload.tool_use_id ?? event.payload.relayId ?? (event.payload.toolCall as any)?.id;
  if (nativeId === undefined) return `${event.harness}:${event.sessionId}:${event.kind}:${Bun.hash(JSON.stringify(event.payload))}`;
  return `${event.harness}:${event.sessionId}:${event.kind}:${nativeId}`;
}
