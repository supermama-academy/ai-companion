import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { command, saveJson } from './integrations';
import { answersOf, object, type Answer, type RelayEvent } from './protocol';
import type { RelayStore } from './store';
import { recordAnswer, receiptStatus } from './answer-history';
import instructions from './artifacts/controller.txt' with { type: 'text' };

type Job = {
  id: string; requestId: string; sessionId: string; turnId: string; questionId: string;
  answers: Answer[]; createdAt: string; status: 'queued' | 'claimed' | 'sent' | 'completed' | 'blocked' | 'stale' | 'uncertain';
  note?: string; evidence?: Record<string, unknown>;
};
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

/** The CLI only wakes an idle Desktop controller. It never impersonates the target's native tool result. */
export class RelayController {
  private file: string;
  threadId?: string;
  jobs: Job[] = [];
  constructor(private root: string, private store: RelayStore, private connection: string,
    private execute = command) {
    this.file = join(root, 'controller.json');
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      this.threadId = saved.threadId; this.jobs = saved.jobs ?? [];
      for (const job of this.jobs) if (['queued', 'claimed', 'sent'].includes(job.status)) {
        job.status = 'uncertain'; job.note = 'Companion restarted; inspect the original turn before any further delivery.';
      }
      for (const job of this.jobs) if (job.status === 'completed') delete job.note;
      this.save();
    }
  }
  configure(threadId: unknown) {
    if (!uuid(threadId)) return 400;
    this.threadId = threadId; this.save(); return 200;
  }
  async installHelper() {
    const file = join(this.root, 'agent-relay-control'), next = file + '.next';
    if (process.execPath.endsWith('/bun')) await this.execute([process.execPath, 'build', '--compile', resolve(import.meta.dir, 'controller-cli.ts'), '--outfile', next]);
    else copyFileSync(process.execPath, next);
    chmodSync(next, 0o700); renameSync(next, file);
  }
  summary() { return { threadId: this.threadId, method: 'controller', jobs: this.jobs.map(({ answers, ...job }) => job) }; }
  observe(event: RelayEvent) {
    if (event.harness !== 'codex' || event.sessionId === this.threadId) return;
    if (event.questions?.length && !event.answerDelivery && this.threadId && event.payload.tool_name === 'request_user_input_async' && typeof event.turnId === 'string' && typeof event.payload.tool_use_id === 'string') {
      event.answerDelivery = 'controller'; event.answerStatus = 'pending';
      event.note = 'Delivered as a controller message; native question-card closure is not confirmed.';
    }
    if (['Stop', 'SessionEnd'].includes(event.type)) {
      for (const question of this.store.history) if (question.harness === 'codex' && question.sessionId === event.sessionId &&
        (event.type === 'SessionEnd' || question.turnId === event.turnId) && question.answerStatus === 'pending') {
        question.answerStatus = 'closed'; question.note = 'The original turn ended.'; receiptStatus(question, 'closed');
      }
      for (const job of this.jobs) if (job.sessionId === event.sessionId &&
        (event.type === 'SessionEnd' || job.turnId === event.turnId) && ['queued','claimed'].includes(job.status)) {
        // A Stop may arrive between send_message_to_thread and the result callback.
        job.note = 'Target ended; the controller must confirm whether delivery preceded completion.';
        if (job.status === 'queued') {
          job.status = 'stale';
          const question = this.store.history.find(e => e.id === job.requestId);
          if (question) { question.answerStatus = 'closed'; question.note = 'The original turn ended before controller delivery.'; receiptStatus(question, 'closed', job.id); }
        }
      }
      this.save();
    }
  }
  async answer(event: RelayEvent, input: unknown) {
    if (!this.threadId || event.answerDelivery !== 'controller' || event.answerStatus !== 'pending') return 409;
    const answers = answersOf(event.questions!, input);
    if (!answers) return 400;
    if (this.jobs.some(job => job.requestId === event.id && job.status !== 'blocked')) return 409;
    const job: Job = { id: crypto.randomUUID(), requestId: event.id, sessionId: event.sessionId,
      turnId: String(event.turnId), questionId: event.payload.tool_use_id as string, answers,
      createdAt: new Date().toISOString(), status: 'queued' };
    this.jobs.push(job); this.save();
    recordAnswer(event, answers, 'relay', 'queued', job.id, job.createdAt);
    event.answerStatus = 'queued'; event.note = 'Queued for the controller. Delivery is not yet confirmed.'; this.store.publish();
    // One bounded acknowledgement deadline, never a retry or polling loop.
    setTimeout(() => {
      if (job.status !== 'queued') return;
      this.operate(job.id, 'blocked', { note: 'Controller did not claim this job within 90 seconds. No answer was sent. You can retry.' });
    }, 90000).unref();
    const helper = join(this.root, 'agent-relay-control');
    const shellQuote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
    const invocation = [helper, '--relay-controller', '--connection', this.connection, '--job', job.id].map(shellQuote).join(' ');
    const prompt = instructions.replaceAll('{{HELPER}}', invocation);
    try {
      await this.execute([Bun.which('codex') || '/opt/homebrew/bin/codex', 'queue', '--thread', this.threadId, '--message', prompt, '--resume'], 20000);
    } catch {
      // Queue writes can succeed before resume fails. Never automatically enqueue a second job.
      job.note = 'CLI delivery is uncertain. Inspect the controller before retrying.'; this.save();
    }
    return 202;
  }
  operate(id: string, action: string, input: unknown) {
    const job = this.jobs.find(job => job.id === id);
    if (!job) return { status: 404 };
    const event = this.store.history.find(e => e.id === job.requestId);
    if (action === 'read') return { status: 200, body: { ...job, questions: event?.questions } };
    if (!object(input)) return { status: 400 };
    if (action === 'claim') {
      if (job.status !== 'queued' || !event || event.answerStatus !== 'queued' || input.sessionId !== job.sessionId ||
        input.turnId !== job.turnId || input.questionId !== job.questionId || input.active !== true ||
        this.store.history.some(e => e.harness === 'codex' && e.sessionId === job.sessionId &&
          (e.type === 'SessionEnd' && Date.parse(e.receivedAt) >= Date.parse(event.receivedAt) ||
            e.type === 'Stop' && e.turnId === job.turnId))) return { status: 409 };
      job.status = 'claimed';
    } else if (action === 'sent') {
      if (job.status !== 'claimed') return { status: 409 };
      job.status = 'sent'; if (event) { event.answerStatus = 'submitted'; receiptStatus(event, 'submitted', job.id); event.note = 'Answer sent by the controller. Waiting for target continuation.'; }
    } else if (action === 'complete') {
      if (job.status !== 'sent' || input.sessionId !== job.sessionId || input.turnId !== job.turnId ||
        input.continued !== true || typeof input.response !== 'string' || !input.response.trim()) return { status: 409 };
      if (job.answers.some(answer => [...answer.selected, ...(answer.custom ? [answer.custom] : [])].some(value => !input.response.includes(value)))) return { status: 409 };
      // Completion needs both the controller's same-turn readback and the genuine lifecycle event.
      const stopped = this.store.history.find(e => e.harness === 'codex' && e.type === 'Stop' && e.sessionId === job.sessionId && e.turnId === job.turnId);
      if (!stopped) return { status: 409 };
      job.status = 'completed'; job.evidence = input; delete job.note;
      if (event) { event.answerStatus = 'resolved'; receiptStatus(event, 'resolved', job.id); event.note = 'Controller readback confirmed continuation and completion of the original turn. Native card closure is not confirmed.'; }
    } else if (action === 'blocked' || action === 'stale') {
      if (job.status !== 'queued' || typeof input.note !== 'string') return { status: 409 };
      job.status = action; job.note = input.note.slice(0, 1000);
      if (event) { event.answerStatus = action === 'blocked' ? 'pending' : 'closed'; receiptStatus(event, action === 'blocked' ? 'failed' : 'closed', job.id); event.note = job.note; }
    } else return { status: 400 };
    this.save(); this.store.publish(); return { status: 200, body: { status: job.status } };
  }
  private save() { saveJson(this.file, { threadId: this.threadId, jobs: this.jobs }); }
}
