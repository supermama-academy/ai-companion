import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isHarness, isHookHarness } from './catalog';
import { hookObservation } from './observations';
import { type Answer, type RelayEvent, answersOf, object } from './protocol';

type Pending = { event: RelayEvent; finish: (answer?: Answer[]) => void };
/** The original Host connection owns each pending request. Disk restores history only. */
export class RelayStore {
  history: RelayEvent[] = [];
  pending = new Map<string, Pending>();
  private listeners = new Set<() => void>();
  private path: string;
  constructor(root: string) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.path = join(root, 'history.json');
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8'));
      if (!Array.isArray(saved)) throw Error('Invalid Relay history');
      this.history = saved.filter(e => object(e) && typeof e.id === 'string' &&
        isHarness(e.harness) && typeof e.sessionId === 'string' && object(e.payload));
      for (const event of this.history) if (!event.questions && isHookHarness(event.harness)) {
        const questions = hookObservation(event.harness, event.payload)?.questions;
        if (questions) event.questions = questions;
      }
      for (const event of this.history) if (['pending', 'submitted'].includes(event.answerStatus ?? '')) {
        event.answerStatus = 'closed'; event.note = 'Companion restarted. The original request is disconnected.';
      }
    } catch (error: any) { if (error.code !== 'ENOENT') console.warn('[relay] history could not be restored'); }
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  publish() {
    // Keep pending cards while bounding accepted history by count and encoded bytes.
    while (this.history.length > 200 || Buffer.byteLength(JSON.stringify(this.history)) > 12 * 1024 * 1024) {
      const index = this.history.findLastIndex(e => e.answerStatus !== 'pending' && e.answerStatus !== 'submitted');
      if (index < 0) break;
      this.history.splice(index, 1);
    }
    const next = this.path + '.tmp';
    writeFileSync(next, JSON.stringify(this.history), { mode: 0o600 }); renameSync(next, this.path);
    for (const listener of this.listeners) listener();
  }
  add(input: Omit<RelayEvent, 'id' | 'receivedAt'>) {
    const event: RelayEvent = { ...input, id: crypto.randomUUID(), receivedAt: new Date().toISOString() };
    this.history.unshift(event); this.publish(); return event;
  }
  wait(event: RelayEvent, signal: AbortSignal): Promise<Answer[] | undefined> {
    return new Promise(resolve => {
      const abort = () => finish();
      const finish = (answer?: Answer[]) => {
        if (!this.pending.delete(event.id)) return;
        signal.removeEventListener('abort', abort);
        event.answerStatus = answer ? 'submitted' : 'closed';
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
    this.publish(); return 204;
  }
  release(harness?: string) {
    for (const request of this.pending.values()) if (!harness || request.event.harness === harness) request.finish();
    for (const event of this.history) if ((!harness || event.harness === harness) && event.answerStatus === 'submitted') {
      event.answerStatus = 'closed'; event.note = 'The native answer connection was released.';
    }
    this.publish();
  }
  clear() { this.release(); this.history = []; this.publish(); }
}
