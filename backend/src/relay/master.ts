import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveJson } from './integrations';
import { answersOf, type Answer, type Question, type RelayEvent, object } from './protocol';
import { recordAnswer, receiptStatus } from './answer-history';
import type { RelayStore } from './store';
import instructions from './artifacts/master-instructions.txt' with { type: 'text' };

type Target = 'antigravity' | 'codex';
const targetOf = (j: MasterJob): Target => j.harness ?? 'antigravity';
type Stage = 'queued' | 'claimed' | 'submitting' | 'sent' | 'resolved' | 'blocked' | 'stale' | 'uncertain';
export type MasterJob = { id: string; requestId: string; sessionId: string; callId: string; harness?: Target; turnId?: string; stepIdx?: number;
  answers: Answer[]; createdAt: string; questionReceivedAt: string; stage: Stage; deadline: string;
  masterSessionId?: string; note?: string; nativeResult?: string; completed?: boolean; generation?: string };
type Endpoint = { port: number; generation: string; pid: number };
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v);
const active = (j: MasterJob) => ['queued', 'claimed', 'submitting', 'sent', 'uncertain'].includes(j.stage);
function nativeValues(result: string, length: number) {
  const entries = [...result.matchAll(/^A(\d+):[ \t]*([\s\S]*?)(?=^A\d+:|(?![\s\S]))/gm)];
  if (entries.length !== length || new Set(entries.map(m => m[1])).size !== length) return;
  const values = Array.from({length}, (_, i) => entries.find(m => Number(m[1]) === i + 1)?.[2]?.trim());
  if (values.some(v => !v || v.length > 2000)) return;
  return values as string[];
}
export function nativeResultMatches(result: string, answers: Answer[]) {
  const values = nativeValues(result, answers.length);
  return !!values && answers.every((a, index) => values[index] === [...a.selected, ...(a.custom ? [a.custom] : [])].join(', '));
}
function nativeAnswerReceipt(questions: Question[], result: string): Answer[] | undefined {
  const values = nativeValues(result, questions.length); if (!values) return;
  const input = Object.fromEntries(questions.map((q, i) => {
    const value = values[i]!, index = q.options?.findIndex(o => o.label === value) ?? -1;
    return [q.id, index < 0 ? { selected: [], custom: value } : { selected: [index] }];
  }));
  return answersOf(questions, input);
}
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

/** DSH owns all desktop operations. Companion admits jobs and verifies native outcomes. */
export class RelayMaster {
  private file: string;
  private endpointPath: string;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  enabled = false;
  verified = false;
  testSessionId?: string;
  codexEnabled = false;
  codexVerified = false;
  codexTestSessionId?: string;
  jobs: MasterJob[] = [];
  constructor(private root: string, private store: RelayStore, private connection: string,
    private transport: typeof fetch = fetch) {
    this.file = join(root, 'master.json'); this.endpointPath = join(root, 'master-endpoint.json');
    if (existsSync(this.file)) {
      const saved = JSON.parse(readFileSync(this.file, 'utf8'));
      this.enabled = saved.enabled === true; this.verified = saved.verified === true;
      this.testSessionId = saved.testSessionId;
      this.codexEnabled = saved.codexEnabled === true; this.codexVerified = saved.codexVerified === true; this.codexTestSessionId = saved.codexTestSessionId; this.jobs = saved.jobs || [];
      for (const job of this.jobs) if (active(job)) { job.stage = 'uncertain'; job.note = 'Companion restarted. Inspect the original dialog before any further input.'; }
      this.save();
    }
  }
  summary() { return { enabled: this.enabled, verified: this.verified, testSessionId: this.testSessionId,
    method: 'computer-use', masterHarness: 'deepseek', targets: { antigravity: this.target('antigravity'), codex: this.target('codex') }, jobs: this.jobs.map(({ answers, nativeResult, ...j }) => j) }; }
  target(harness: Target) { return harness === 'codex' ? { enabled: this.codexEnabled, verified: this.codexVerified, testSessionId: this.codexTestSessionId } : { enabled: this.enabled, verified: this.verified, testSessionId: this.testSessionId }; }
  available(harness: Target) { const t = this.target(harness); return t.enabled && t.verified; }
  configure(input: unknown) {
    if (!object(input) || input.harness !== undefined && !['antigravity','codex'].includes(input.harness) || typeof input.enabled !== 'boolean' || input.testSessionId !== undefined && !uuid(input.testSessionId)) return 400;
    const harness: Target = input.harness === 'codex' ? 'codex' : 'antigravity';
    if (harness === 'codex') { this.codexEnabled = input.enabled; this.codexTestSessionId = input.testSessionId; }
    else { this.enabled = input.enabled; this.testSessionId = input.testSessionId; }
    const settings = this.target(harness);
    if (!settings.enabled) { for (const job of this.jobs) if (targetOf(job) === harness && active(job)) this.cancel(job, 'Master disabled. Inspect before retrying.'); }
    // The local operator may arm a specific, recently observed test session after
    // its hook arrives. Never reopen a closed card or a natively settled request.
    if (settings.enabled && settings.testSessionId) for (const q of this.store.history) {
      if (q.harness !== harness || q.sessionId !== settings.testSessionId || !q.questions || ![undefined,'pending'].includes(q.answerStatus) || !!q.answerHistory?.length ||
          Date.now() - Date.parse(q.receivedAt) > 900000) continue;
      const closed = this.store.history.some(e => e.harness === q.harness && e.sessionId === q.sessionId &&
        Date.parse(e.receivedAt) >= Date.parse(q.receivedAt) && (e.type === 'SessionEnd' || e.type === 'Stop' && (harness === 'codex' ? e.turnId === q.turnId : e.payload.fullyIdle !== false) ||
          e.type === 'PostToolUse' && (e.payload.toolCall as any)?.id === (q.payload.toolCall as any)?.id));
      if (!closed) this.observe(q);
    }
    this.save(); this.store.publish(); return 200;
  }
  allowed(event: RelayEvent) { if (!['antigravity','codex'].includes(event.harness)) return false; const t = this.target(event.harness as Target); return t.enabled && (t.verified || event.sessionId === t.testSessionId); }
  observe(event: RelayEvent) {
    if (event.harness === 'codex') { this.observeCodex(event); return; }
    if (event.harness !== 'antigravity') return;
    const p = event.payload, tool = object(p.toolCall) ? p.toolCall : {};
    if (event.questions?.length && this.allowed(event) && typeof tool.id === 'string' && Number.isSafeInteger(p.stepIdx)) {
      event.answerDelivery = 'computer-use'; event.answerStatus ??= 'pending';
      event.note = 'Experimental: DSH operates Antigravity’s native form. Mac must be awake and unlocked.';
    }
    if (event.type === 'PostToolUse' && tool.name === 'ask_question' && typeof tool.id === 'string') {
      const question = this.store.history.find(q => q.harness === 'antigravity' && q.questions && q.sessionId === event.sessionId &&
        (q.payload.toolCall as any)?.id === tool.id && q.payload.stepIdx === p.stepIdx);
      if (!question) return;
      const job = this.jobs.findLast(j => j.requestId === question.id && j.stage !== 'blocked');
      if (typeof p.error === 'string' && p.error || typeof p.result !== 'string' || !p.result.trim()) {
        question.answerStatus = 'closed'; question.note = 'The native question ended without a confirmed answer.';
        if (job && active(job)) { this.cancel(job, 'The native question ended without a confirmed answer.'); job.stage = 'stale'; receiptStatus(question, 'closed', job.id); }
      } else if (job && ['submitting','sent','uncertain'].includes(job.stage) && nativeResultMatches(p.result, job.answers)) {
        job.stage = 'resolved'; job.nativeResult = p.result; this.clearTimer(job.id);
        question.answerStatus = 'resolved'; question.note = 'Antigravity’s original question tool returned the submitted values.';
        receiptStatus(question, 'resolved', job.id);
      } else {
        question.answerStatus = 'answered-in-app'; question.note = 'Answered in Antigravity.';
        const answers = nativeAnswerReceipt(question.questions!, p.result);
        if (answers) recordAnswer(question, answers, 'native', 'resolved', `native:${tool.id}`, event.receivedAt);
        if (job && active(job)) { this.clearTimer(job.id); job.stage = 'stale'; receiptStatus(question, 'superseded', job.id); void this.dispatch('cancel', { jobId: job.id }).catch(() => {}); }
      }
      this.save();
    }
    if (event.type === 'Stop' && p.fullyIdle !== false) {
      for (const job of this.jobs.filter(j => targetOf(j) === 'antigravity' && j.sessionId === event.sessionId && Date.parse(event.receivedAt) >= Date.parse(j.createdAt))) {
        if (job.stage === 'resolved' && p.fullyIdle === true && !p.error && p.terminationReason === 'NO_TOOL_CALL') job.completed = true;
        else if (active(job)) { this.cancel(job, 'The Antigravity turn ended before confirmed delivery.'); job.stage = 'stale'; }
      }
      for (const q of this.store.history) if (q.harness === 'antigravity' && q.sessionId === event.sessionId && Date.parse(q.receivedAt) <= Date.parse(event.receivedAt) && q.answerStatus === 'pending') { q.answerStatus = 'closed'; q.note = 'The native turn ended.'; }
      this.save();
    }
  }
  private observeCodex(event: RelayEvent) {
    const p = event.payload;
    if (event.questions?.length && this.allowed(event) && typeof event.turnId === 'string' && typeof p.tool_use_id === 'string' &&
        ['request_user_input','request_user_input_async'].includes(String(p.tool_name)) && !event.answerHistory?.length &&
        [undefined,'pending'].includes(event.answerStatus)) {
      event.answerDelivery = 'computer-use'; event.answerStatus = 'pending';
      event.note = 'Experimental: DSH answers only the matching visible Codex question dialog. Mac must be awake and unlocked.';
    }
    if (!['Stop','SessionEnd'].includes(event.type)) return;
    const questions = this.store.history.filter(q => q.harness === 'codex' && q.sessionId === event.sessionId && q.questions &&
      q.answerDelivery === 'computer-use' && Date.parse(q.receivedAt) <= Date.parse(event.receivedAt) &&
      (event.type === 'SessionEnd' || q.turnId === event.turnId));
    for (const q of questions) {
      const job = this.jobs.findLast(j => targetOf(j) === 'codex' && j.requestId === q.id && j.stage !== 'blocked');
      const response = p.last_assistant_message;
      const values = job?.answers.flatMap(a => [...a.selected, ...(a.custom ? [a.custom] : [])]);
      // Codex hooks provide no structured question-result event. Only the exact
      // original turn's genuine Stop and complete answer readback can confirm it.
      if (job && ['submitting','sent','uncertain'].includes(job.stage) && event.type === 'Stop' &&
          typeof response === 'string' && values?.length && values.every(v => response.includes(v))) {
        job.stage = 'resolved'; job.nativeResult = response; job.completed = true; this.clearTimer(job.id);
        q.answerStatus = 'resolved'; q.note = 'Codex completed the original turn with the submitted values. Dialog submission was observed by DSH.';
        receiptStatus(q, 'resolved', job.id);
      } else if (job && active(job)) {
        this.cancel(job, 'The Codex turn ended without confirmed answer readback. Inspect the original conversation.');
      } else if (q.answerStatus === 'pending') {
        q.answerStatus = 'closed'; q.note = 'The original Codex turn ended.';
      }
    }
    this.save();
  }
  async answer(event: RelayEvent, input: unknown) {
    if (!this.allowed(event) || event.answerDelivery !== 'computer-use' || event.answerStatus !== 'pending') return 409;
    const answers = answersOf(event.questions!, input); if (!answers) return 400;
    if (this.jobs.some(j => active(j)) || this.jobs.some(j => j.requestId === event.id && !['blocked'].includes(j.stage))) return 409;
    const tool = event.payload.toolCall as any;
    const harness = event.harness as Target;
    const job: MasterJob = { id: crypto.randomUUID(), requestId: event.id, sessionId: event.sessionId,
      harness, callId: harness === 'codex' ? event.payload.tool_use_id as string : tool.id,
      ...(harness === 'codex' ? { turnId: String(event.turnId) } : { stepIdx: event.payload.stepIdx as number }), answers, createdAt: new Date().toISOString(),
      questionReceivedAt: event.receivedAt, deadline: new Date(Date.now() + 180000).toISOString(), stage: 'queued' };
    this.jobs.push(job); this.save(); recordAnswer(event, answers, 'relay', 'queued', job.id, job.createdAt);
    event.answerStatus = 'queued'; event.note = 'Waiting for the DSH master. No answer has been sent.'; this.store.publish();
    this.timers.set(job.id, setTimeout(() => {
      if (!active(job)) return;
      job.stage = 'uncertain'; job.note = 'Master deadline expired. Inspect the original dialog; do not automatically resubmit.';
      receiptStatus(event, 'uncertain', job.id); event.note = job.note;
      this.save(); this.store.publish(); void this.dispatch('cancel', { jobId: job.id }).catch(() => {});
    }, 180000).unref());
    void this.deliver(job); return 202;
  }
  private async deliver(job: MasterJob) {
    try {
      const helper = [join(this.root, 'agent-relay-control'), '--relay-master', '--connection', this.connection, '--job', job.id].map(quote).join(' ');
      const result = await this.dispatch('dispatch', { jobId: job.id, deadline: job.deadline,
        prompt: instructions.replaceAll('{{HELPER}}', helper) });
      if (typeof result.sessionId === 'string') job.masterSessionId = result.sessionId;
      this.save(); this.store.publish();
    } catch (error: any) {
      // A definitive readiness rejection occurs before prompt admission. Lost replies are ambiguous.
      if (error.definite && job.stage === 'queued') this.operate(job.id, 'blocked', { note: error.message });
      else if (active(job)) { job.stage = 'uncertain'; job.note = 'DSH dispatch was not confirmed. Inspect before any retry.';
        const event = this.store.history.find(e => e.id === job.requestId); if (event) { receiptStatus(event, 'uncertain', job.id); event.note = job.note; }
        this.save(); this.store.publish(); }
    }
  }
  async probe() { try { return await this.dispatch('status', {}); } catch (error) { return { ready: false, error: String(error) }; } }
  private async dispatch(action: string, body: unknown): Promise<any> {
    let endpoint: Endpoint;
    try { endpoint = JSON.parse(readFileSync(this.endpointPath, 'utf8')); } catch { throw Object.assign(Error('DSH master plugin is unavailable.'), { definite: true }); }
    if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535 || !uuid(endpoint.generation)) throw Object.assign(Error('Invalid DSH endpoint.'), { definite: true });
    const connection = JSON.parse(readFileSync(this.connection, 'utf8'));
    let response: Response;
    try { response = await this.transport(`http://127.0.0.1:${endpoint.port}/master/${action}`, { method: 'POST',
      headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json', 'X-Relay-Generation': endpoint.generation },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12000) });
    } catch (error: any) {
      // A refused TCP connection cannot have admitted a prompt. Other transport
      // failures may occur after admission and must remain uncertain.
      if (error?.code === 'ECONNREFUSED' || error?.cause?.code === 'ECONNREFUSED')
        throw Object.assign(Error('DSH is not running. Reopen it and retry.'), { definite: true });
      throw error;
    }
    const value = await response.json() as any;
    if (!response.ok) throw Object.assign(Error(value.error || 'DSH rejected the job.'), { definite: [400,401,403,409,503].includes(response.status) });
    return value;
  }
  operate(id: string, action: string, input: unknown) {
    const job = this.jobs.find(j => j.id === id); if (!job) return { status: 404 };
    const event = this.store.history.find(e => e.id === job.requestId);
    if (action === 'read') return { status: 200, body: { ...job, questions: event?.questions,
      harness: targetOf(job), workspace: event?.payload.cwd, lastUserInput: event?.payload.lastUserInput, context: event?.context,
      application: targetOf(job) === 'codex' ? 'com.openai.codex' : 'com.google.antigravity' } };
    if (!object(input)) return { status: 400 };
    // A native result can arrive before the master finishes its UI readback.
    // Acknowledge that late checkpoint without reopening or resubmitting anything.
    if (action === 'sent' && job.stage === 'resolved' && input.dialogClosed === true) return { status: 200, body: { stage: 'resolved' } };
    if (action !== 'finished' && Date.now() >= Date.parse(job.deadline)) return { status: 409 };
    const live = event && this.allowed(event) && ['queued','submitted'].includes(event.answerStatus || '') && Date.now() < Date.parse(job.deadline);
    if (action === 'claim') {
      if (!live || job.stage !== 'queued' || input.sessionId !== job.sessionId || input.callId !== job.callId || (targetOf(job) === 'codex' ? input.turnId !== job.turnId : input.stepIdx !== job.stepIdx) || input.matched !== true || targetOf(job) === 'codex' && input.dialogVisible !== true) return { status: 409 };
      // Codex can commit a single-question answer on the radio click itself.
      // Arm the commit boundary atomically before granting any answer input.
      job.stage = targetOf(job) === 'codex' ? 'submitting' : 'claimed';
    } else if (action === 'submitting') {
      if (!live || job.stage !== 'claimed' && !(targetOf(job) === 'codex' && job.stage === 'submitting')) return { status: 409 };
      job.stage = 'submitting';
    } else if (action === 'sent') {
      if (!live || job.stage !== 'submitting' || input.dialogClosed !== true) return { status: 409 };
      job.stage = 'sent'; event!.answerStatus = 'submitted'; event!.note = 'Answer sent through the agent’s native UI. Waiting for matching native evidence.';
      receiptStatus(event!, 'submitted', job.id);
    } else if (action === 'finished') {
      if (typeof input.sessionId !== 'string') return { status: 400 };
      if (job.masterSessionId && input.sessionId !== job.masterSessionId) return { status: 409 };
      job.masterSessionId = input.sessionId;
      if (['queued','claimed','submitting'].includes(job.stage)) {
        job.stage = 'uncertain'; job.note = 'DSH finished without a confirmed submission. Inspect the native dialog.';
        if (event) { event.note = job.note; receiptStatus(event, 'uncertain', id); }
      }
    } else if (action === 'blocked' && ['queued','claimed'].includes(job.stage)) {
      if (typeof input.note !== 'string') return { status: 400 };
      job.stage = 'blocked'; job.note = input.note.slice(0,1000); this.clearTimer(id);
      if (event) { event.answerStatus = 'pending'; event.note = job.note; receiptStatus(event, 'failed', id); }
    } else if (action === 'uncertain' && active(job)) {
      job.stage = 'uncertain'; job.note = typeof input.note === 'string' ? input.note.slice(0,1000) : 'Submission outcome is unknown.';
      if (event) { event.note = job.note; receiptStatus(event, 'uncertain', id); }
    } else return { status: 409 };
    this.save(); this.store.publish(); return { status: 200, body: { stage: job.stage } };
  }
  verify(id: unknown) {
    const job = this.jobs.find(j => j.id === id);
    if (!job || job.stage !== 'resolved' || !job.completed || !job.masterSessionId || Date.parse(job.createdAt) - Date.parse(job.questionReceivedAt) < 310000) return 409;
    if (targetOf(job) === 'codex') { this.codexVerified = true; this.codexTestSessionId = undefined; }
    else { this.verified = true; this.testSessionId = undefined; } this.save(); this.store.publish(); return 200;
  }
  private cancel(job: MasterJob, note: string) {
    const unsafe = ['submitting','sent','uncertain'].includes(job.stage);
    job.stage = unsafe ? 'uncertain' : 'stale'; job.note = note; this.clearTimer(job.id);
    const event = this.store.history.find(e => e.id === job.requestId);
    if (event) { event.answerStatus = 'closed'; event.note = note; receiptStatus(event, unsafe ? 'uncertain' : 'closed', job.id); }
    void this.dispatch('cancel', { jobId: job.id }).catch(() => {});
  }
  release(harness?: string) { if (!harness || ['deepseek','antigravity','codex'].includes(harness)) { for (const job of this.jobs) if (active(job) && (!harness || harness === 'deepseek' || targetOf(job) === harness)) this.cancel(job, 'Master connection released.'); this.save(); } }
  private clearTimer(id: string) { clearTimeout(this.timers.get(id)); this.timers.delete(id); }
  private save() { this.jobs = this.jobs.slice(-128); saveJson(this.file, { enabled: this.enabled, verified: this.verified, testSessionId: this.testSessionId, codexEnabled: this.codexEnabled, codexVerified: this.codexVerified, codexTestSessionId: this.codexTestSessionId, jobs: this.jobs }); }
}
