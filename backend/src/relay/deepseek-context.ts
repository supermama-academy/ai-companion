import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveJson } from './integrations';
import { object, type RelayEvent } from './protocol';
import { excerpt, timestamp, type ContextMessage, type QuestionContext } from './context';

type Entry = { seq: number; workspace?: string; title?: string; message?: ContextMessage };
type Session = { id: string; observed: number; entries: Entry[]; evicted: boolean };
/** Reduced native records survive raw-history eviction. Never read conversation files or infer sources. */
export class DeepSeekContextCache {
  private path: string;
  private sessions = new Map<string, Session>();
  constructor(root: string) {
    this.path = join(root, 'deepseek-context.json');
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8'));
      if (Array.isArray(saved)) for (const s of saved) if (typeof s.id === 'string' && Number.isSafeInteger(s.observed) && Array.isArray(s.entries)) this.sessions.set(s.id, s);
    } catch { /* A missing/corrupt cache omits context, never questions. */ }
  }
  observe(input: any) {
    const e = input.event;
    if (typeof input.sessionId !== 'string' || !object(e) || !Number.isSafeInteger(e.seq) || e.seq < 0) return;
    const session: Session = this.sessions.get(input.sessionId) ?? { id: input.sessionId, observed: -1, entries: [], evicted: false };
    // The plugin serializes committed events. Replays/duplicates cannot rewrite captured text.
    if (e.seq <= session.observed) return;
    if (session.observed >= 0 && e.seq > session.observed + 1) session.evicted = true;
    session.observed = e.seq;
    const entry: Entry = { seq: e.seq, ...(typeof input.workspace === 'string' && { workspace: input.workspace.slice(0, 4096) }) };
    const d = e.data;
    if (e.type === 'session/title' && typeof d?.title === 'string') entry.title = d.title.slice(0, 2000);
    const message = e.type === 'user/message' ? d : e.type === 'assistant/message' ? d?.message : undefined;
    const human = e.type === 'user/message' && message?.role === 'user' && message.source?.kind === 'user';
    const model = e.type === 'assistant/message' && message?.role === 'assistant' && message.source?.kind === 'model';
    if ((human || model) && Array.isArray(message.content)) {
      const text = message.content.filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text).join('\n');
      if (text) entry.message = excerpt({ id: typeof message.id === 'string' ? message.id : `seq:${e.seq}`, role: human ? 'user' : 'assistant',
        source: message.source.kind, text, seq: e.seq, ...(timestamp(e.time) && { timestamp: timestamp(e.time) }),
        ...(['string', 'number'].includes(typeof d.turn) && { turnId: d.turn }) });
    }
    // Keep reduced records; observed advances for every native event, including those without visible text.
    if (entry.workspace === session.entries.findLast(r => r.workspace !== undefined)?.workspace) delete entry.workspace;
    if (entry.message || entry.title !== undefined || entry.workspace !== undefined) session.entries.push(entry);
    while (session.entries.length > 128) {
      // Preserve metadata until a newer version exists, while retaining recent text.
      const index = session.entries.findIndex((r, i) => i < session.entries.length - 1 &&
        (!r.title || session.entries.slice(i + 1).some(n => n.title !== undefined)) &&
        (!r.workspace || session.entries.slice(i + 1).some(n => n.workspace !== undefined)));
      if (index < 0) break;
      session.entries.splice(index, 1); session.evicted = true;
    }
    this.sessions.delete(session.id); this.sessions.set(session.id, session);
    while (this.sessions.size > 128 || Buffer.byteLength(JSON.stringify([...this.sessions.values()])) > 4 * 1024 * 1024) this.sessions.delete(this.sessions.keys().next().value!);
    saveJson(this.path, [...this.sessions.values()]);
  }
  attach(event: RelayEvent): boolean {
    const through = event.payload.contextThroughSeq;
    if (event.harness !== 'deepseek' || !event.questions || !Number.isSafeInteger(through) || Number(through) < 0 ||
      (event.context && !event.context.boundaryPending)) return false;
    const session = this.sessions.get(event.sessionId);
    const entries = session?.entries.filter(e => e.seq <= Number(through)) ?? [];
    const messages = entries.flatMap(e => e.message ? [e.message] : []);
    const seen = new Set<string>();
    const unique = messages.filter(m => { if (seen.has(m.id)) return false; seen.add(m.id); return true; });
    const workspace = entries.findLast(e => e.workspace !== undefined)?.workspace ?? (typeof event.payload.workspace === 'string' ? event.payload.workspace : undefined);
    const title = entries.findLast(e => e.title !== undefined)?.title;
    const pending = !session || session.observed < Number(through);
    const context: QuestionContext = { source: 'deepseek.session-events', sessionId: event.sessionId, throughSeq: Number(through),
      capturedAt: new Date().toISOString(), ...(workspace && { workspace }), ...(title && { title }),
      messages: unique.slice(-4), messagesTruncated: unique.length > 4, windowTruncated: session?.evicted ?? false,
      ...(pending && { boundaryPending: true }) };
    event.context = context;
    return true;
  }
  /** Only live boundary-marked questions are completed; disk history is never reconstructed. */
  update(history: RelayEvent[], sessionId: string) {
    let changed = false;
    for (const event of history) if (event.sessionId === sessionId && event.context?.boundaryPending &&
      ['pending', 'queued', 'submitted', 'resolved', 'answered-in-app'].includes(event.answerStatus ?? '')) changed = this.attach(event) || changed;
    return changed;
  }
}
