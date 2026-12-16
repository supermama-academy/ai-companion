import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHarness, isHookHarness } from './catalog';
import { hookObservation } from './observations';
import { type Answer, type RelayEvent, answersOf, object } from './protocol';
import { activityKey, present } from './activity';
import { saveJson } from './integrations';
import { recordAnswer, receiptStatus, settleAnswers, nativeAnswersOf } from './answer-history';
import { timestamp } from './context';

type Pending = { event: RelayEvent; finish: (answer?: Answer[]) => void };
/** The original Host connection owns each pending request. Disk restores history only. */
export class RelayStore {
  history: RelayEvent[] = [];
  pending = new Map<string, Pending>();
  private listeners = new Set<() => void>();
  private path: string;
  private metricsPath: string;
  private counted = new Set<string>();
  counters: Record<string, number> = {};
  constructor(root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.path = join(root, 'history.json');
    this.metricsPath = join(root, 'counters.json');
    try {
      const metrics = JSON.parse(readFileSync(this.metricsPath, 'utf8'));
      this.counted = new Set(metrics.counted); this.counters = metrics.counters;
    } catch (error: any) { if (error.code !== 'ENOENT') console.warn('[relay] counters could not be restored'); }
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8'));
      if (!Array.isArray(saved)) throw Error('Invalid Relay history');
      this.history = saved.filter(e => object(e) && typeof e.id === 'string' &&
        isHarness(e.harness) && typeof e.sessionId === 'string' && object(e.payload));
      for (const event of this.history) if (!event.questions && isHookHarness(event.harness)) {
        const questions = hookObservation(event.harness, event.payload)?.questions;
        if (questions) event.questions = questions;
      }
      for (const event of this.history) if (['pending', 'queued', 'submitted'].includes(event.answerStatus ?? '')) {
        event.answerStatus = 'closed'; event.note = 'Companion restarted. The original request is disconnected.';
      }
      for (const event of this.history) for (const receipt of event.answerHistory || []) if (['queued','submitted'].includes(receipt.status)) receipt.status = 'uncertain';
      for (const event of [...this.history].reverse()) { present(event, this.history); this.count(event); }
    } catch (error: any) { if (error.code !== 'ENOENT') console.warn('[relay] history could not be restored'); }
  }
  private count(event: RelayEvent) {
    const key = activityKey(event);
    if (!key || this.counted.has(key)) return;
    this.counted.add(key); this.counters[event.harness] = (this.counters[event.harness] ?? 0) + 1;
    saveJson(this.metricsPath, { counted: [...this.counted], counters: this.counters });
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  publish() {
    // Product cards and diagnostic hook traffic have independent retention.
    // Pending native calls are never retired just to make space.
    for (const product of [false,true]) {
      const selected = () => this.history.filter(e => ['question','completed'].includes(e.kind ?? '') === product);
      while (selected().length > 200 || Buffer.byteLength(JSON.stringify(selected())) > (product ? 4 : 12) * 1024 * 1024) {
        const index = this.history.findLastIndex(e => ['question','completed'].includes(e.kind ?? '') === product && !['pending','queued','submitted'].includes(e.answerStatus ?? ''));
        if (index < 0) break;
        this.history.splice(index,1);
      }
    }
    const next = this.path + '.tmp';
    writeFileSync(next, JSON.stringify(this.history), { mode: 0o600 }); renameSync(next, this.path);
    for (const listener of this.listeners) listener();
  }
  add(input: Omit<RelayEvent, 'id' | 'receivedAt'>) {
    const event: RelayEvent = { ...input, id: crypto.randomUUID(), receivedAt: new Date().toISOString() };
    present(event, this.history);
    const key = activityKey(event);
    const duplicate = key && this.history.find(old => activityKey(old) === key);
    if (duplicate) return duplicate;
    this.count(event);
    this.history.unshift(event); this.publish(); return event;
  }
  wait(event: RelayEvent, signal: AbortSignal): Promise<Answer[] | undefined> {
    return new Promise(resolve => {
      const abort = () => finish();
      const finish = (answer?: Answer[]) => {
        if (!this.pending.delete(event.id)) return;
        signal.removeEventListener('abort', abort);
        event.answerStatus = answer ? 'submitted' : 'closed';
        if (answer) recordAnswer(event, answer, 'relay', 'submitted');
        else receiptStatus(event, 'closed');
        if (!answer) event.note = 'The original question connection closed.';
        this.publish(); resolve(answer);
      };
      this.pending.set(event.id, { event, finish });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) finish();
    });
  }
  answer(id: string, input: unknown) {
    const request = this.pending.get(id);
    if (!request || request.event.answerStatus !== 'pending') return 409;
    const answers = answersOf(request.event.questions!, input);
    if (!answers) return 400;
    request.finish(answers); return 202;
  }
  settle(relayId: string, outcome: string) {
    const event = this.history.find(e => e.harness === 'deepseek' && e.payload.relayId === relayId);
    if (!event) return 404;
    if (event.outcome === outcome) return 204;
    if (event.outcome || (outcome === 'dashboard' && event.answerStatus !== 'submitted')) return 409;
    this.pending.get(event.id)?.finish();
    event.outcome = outcome;
    event.answerStatus = outcome === 'dashboard' ? 'resolved' : outcome === 'desktop' ? 'answered-in-app' : 'closed';
    if (outcome !== 'canceled') delete event.note;
    settleAnswers(event);
    this.publish(); return 204;
  }
  bindNativeQuestion(question: RelayEvent, input?: any) {
    if (question.harness !== 'deepseek' || !question.questions || question.nativeQuestion || !Number.isSafeInteger(question.payload.contextThroughSeq)) return;
    const native = input ?? this.history.find(e => e.harness === 'deepseek' && e.sessionId === question.sessionId &&
      (e.payload.event as any)?.seq === question.payload.contextThroughSeq)?.payload;
    const call = native?.event?.data;
    if (native?.sessionId !== question.sessionId || native?.event?.seq !== question.payload.contextThroughSeq ||
      native.event.type !== 'tool/call' || call?.name !== 'ask_user_question' || typeof call.callId !== 'string' ||
      !['string','number'].includes(typeof call.turn)) return;
    let args;
    try { args = typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments; } catch { return; }
    if (!Array.isArray(args?.questions) || args.questions.length !== question.questions.length ||
      !question.questions.every(q => args.questions.some((n: any) => n.id === q.id && n.question === q.question))) return;
    question.nativeQuestion = { callId: call.callId, turnId: call.turn };
    question.turnId = call.turn;
  }
  observeDeepSeek(input: any) {
    if (input.event?.type === 'tool/call') for (const question of this.history) if (question.sessionId === input.sessionId) this.bindNativeQuestion(question, input);
    if (input.event?.type !== 'tool/result') return;
    const d = input.event.data, message = d?.message;
    if (message?.role !== 'tool' || message?.source?.kind !== 'tool' || message.isError ||
      typeof message.toolCallId !== 'string' || message.source.callId !== message.toolCallId || !Array.isArray(message.content)) return;
    const question = this.history.find(e => e.harness === 'deepseek' && e.sessionId === input.sessionId && e.nativeQuestion?.callId === message.toolCallId && e.nativeQuestion?.turnId === d.turn);
    if (!question?.questions || question.nativeAnswerResult) return;
    const text = message.content.filter((b: any) => b.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('\n');
    let result;
    try { result = JSON.parse(text); } catch { return; }
    const answers = nativeAnswersOf(question.questions, result?.answers);
    if (!answers) return;
    question.nativeAnswerResult = { callId: message.toolCallId, createdAt: timestamp(input.event.time) || new Date().toISOString(), answers };
    settleAnswers(question);
  }
  release(harness?: string) {
    for (const request of this.pending.values()) if (!harness || request.event.harness === harness) request.finish();
    for (const event of this.history) if ((!harness || event.harness === harness) && ['pending','queued','submitted'].includes(event.answerStatus ?? '')) {
      event.answerStatus = 'closed'; event.note = 'The native answer connection was released.'; receiptStatus(event, 'closed');
    }
    this.publish();
  }
  clear() { this.release(); this.history = []; this.publish(); }
}
