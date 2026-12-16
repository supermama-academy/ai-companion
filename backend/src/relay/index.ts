import { hostname } from 'node:os';
import { constantTimeEqual } from '../auth';
import { object, questionsOf } from './protocol';
import { isHarness, isHookHarness } from './catalog';
import { hookObservation } from './observations';
import { Integrations } from './integrations';
import { RelayStore } from './store';
import { RelayNetwork } from './tailscale';
import { RelayDevices, deviceIdValid } from './devices';
import { RelayController } from './controller';
import { RelayMaster } from './master';
import { codexContextOf } from './context';
import { DeepSeekContextCache } from './deepseek-context';
import { CompanionConnections } from './connections';

const prefix = '/api/v1/relay';
const allowedOrigins = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost:5190',
  'http://127.0.0.1:5190', 'http://localhost:5185', 'http://127.0.0.1:5185', 'https://chat.supermama.academy', 'https://relay.supermama.academy']);
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const problem = (message: string, status = 400) => json({ error: message, message }, status);

export class RelayRuntime {
  readonly integrations: Integrations;
  readonly store: RelayStore;
  readonly network: RelayNetwork;
  readonly devices: RelayDevices;
  readonly controller: RelayController;
  readonly master: RelayMaster;
  readonly contextCache: DeepSeekContextCache;
  readonly connections: CompanionConnections;
  private server?: Bun.Server<{ deviceId?: string }>;
  private unsubscribe?: () => void;
  constructor(root: string, readonly localPort: number) {
    this.integrations = new Integrations(root, localPort);
    this.store = new RelayStore(this.integrations.directory);
    this.contextCache = new DeepSeekContextCache(this.integrations.directory);
    this.network = new RelayNetwork(this.integrations.directory);
    this.devices = new RelayDevices(this.integrations.directory, () => this.store.publish());
    this.connections = new CompanionConnections(this.integrations.directory, () => this.snapshot(), this.devices);
    this.controller = new RelayController(this.integrations.directory, this.store, this.integrations.connectionPath);
    this.master = new RelayMaster(this.integrations.directory, this.store, this.integrations.connectionPath);
  }
  snapshot() {
    return { version: 1, companion: { id: this.integrations.state.id, name: hostname() },
      harnesses: this.integrations.detected().map(h => ({ ...h, messagesRelayed: this.store.counters[h.id] ?? 0,
        answerDelivery: h.nativeAnswers ? 'native' : ['antigravity','codex'].includes(h.id) && this.master.available(h.id as 'antigravity' | 'codex') ? 'computer-use' : h.id === 'codex' && this.controller.threadId ? 'controller' : 'unavailable', eventsObserved: this.store.history.some(e => e.harness === h.id) })),
      devices: this.devices.list(), activity: this.store.history.filter(e => ['question','completed'].includes(e.kind ?? '')), history: this.store.history };
  }
  start() {
    this.server = Bun.serve<{ deviceId?: string }>({ hostname: '127.0.0.1', port: this.localPort + 1,
      maxRequestBodySize: 1024 * 1024, idleTimeout: 0,
      fetch: async (request, server) => {
        if (!request.headers.get('Tailscale-User-Login')) return problem('Connect through Tailscale Serve.', 401);
        const origin = request.headers.get('Origin');
        if (origin && !allowedOrigins.has(origin)) return problem('Origin is not allowed.', 403);
        const path = new URL(request.url).pathname;
        const headers = new Headers({ 'Vary': 'Origin', 'Cache-Control': 'no-store' });
        if (origin) headers.set('Access-Control-Allow-Origin', origin);
        if (request.method === 'OPTIONS') {
          headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
          headers.set('Access-Control-Allow-Headers', 'Content-Type, Idempotency-Key');
          return new Response(null, { status: 204, headers });
        }
        if (path === `${prefix}/live` && request.method === 'GET') {
          const deviceId = new URL(request.url).searchParams.get('deviceId') ?? undefined;
          if (deviceId && (!deviceIdValid(deviceId) || !this.devices.owns(deviceId, request.headers.get('Tailscale-User-Login')!))) return problem('Register this device first.', 403);
          if (server.upgrade(request, { data: { deviceId } })) return;
          return problem('WebSocket required.', 400);
        }
        const response = await this.connections.handle(request) ?? await this.remote(request);
        for (const [key, value] of headers) response.headers.set(key, value);
        return response;
      },
      websocket: {
        idleTimeout: 0,
        open: socket => { socket.subscribe('relay'); if (socket.data.deviceId) this.devices.connected(socket.data.deviceId); socket.send(JSON.stringify(this.snapshot())); },
        close: socket => { if (socket.data.deviceId) this.devices.disconnected(socket.data.deviceId); },
        message: socket => socket.close(1008, 'Use the answer endpoint.'),
      },
    });
    void this.network.restore(this.localPort + 1).catch(() => console.warn('[relay] Open Agents to restore the private connection.'));
    this.connections.changed();
    this.unsubscribe = this.store.subscribe(() => { this.server?.publish('relay', JSON.stringify(this.snapshot())); this.connections.changed(); });
  }
  async remote(request: Request) {
    const path = new URL(request.url).pathname;
    if (request.method === 'POST' && path === `${prefix}/devices/register`) {
      const owner = request.headers.get('Tailscale-User-Login');
      if (!owner) return problem('Connect through Tailscale Serve.', 401);
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return problem('Send JSON.', 415);
      const status = this.devices.register(await request.json().catch(() => null), owner);
      return status === 200 ? json({ registered: true }) : problem('Device registration was refused.', status);
    }
    if (request.method === 'GET' && (path === `${prefix}/snapshot` || path === `${prefix}/identity`)) return json(this.snapshot());
    const match = new RegExp(`^${prefix}/requests/([a-f0-9-]+)/answers$`).exec(path);
    if (request.method === 'POST' && match) {
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return problem('Send JSON.', 415);
      const body = await request.json().catch(() => null);
      const event = this.store.history.find(e => e.id === match[1]);
      if (event && !this.integrations.state.enabled[event.harness]) return problem('Integration disabled.', 409);
      const status = event?.answerDelivery === 'computer-use' ? await this.master.answer(event, body?.answers) : event?.answerDelivery === 'controller' ? await this.controller.answer(event, body?.answers) : this.store.answer(match[1]!, body?.answers);
      return status === 202 ? json({ submitted: true }, status) : problem(status === 400 ? 'Answer every question with a valid choice or write-in.' : 'This question is no longer waiting.', status);
    }
    return problem('Not found.', 404);
  }
  async admin(request: Request) {
    const path = new URL(request.url).pathname.replace('/api/v1/relay-admin', '');
    if (path.startsWith('/ingress/')) return this.ingress(request, path);
    const origin = request.headers.get('origin');
    if (request.method !== 'GET' && origin && !/^http:\/\/(127\.0\.0\.1|localhost):(38000|38888|5178)$/.test(origin)) return problem('Use the local Companion app.', 403);
    try {
      if (request.method === 'GET' && path === '/live') {
        let stop: (() => void) | undefined;
        const stream = new ReadableStream({ start: controller => {
          const send = () => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(this.snapshot())}\n\n`));
          stop = this.store.subscribe(send); send();
          request.signal.addEventListener('abort', () => { stop?.(); try { controller.close(); } catch {} }, { once: true });
        }, cancel: () => stop?.() });
        return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
      }
      if (request.method === 'GET' && path === '/status') return json({ ...this.snapshot(), controller: this.controller.summary(), master: this.master.summary(), network: await this.network.status() });
      if (request.method === 'GET' && path === '/controller') return json(this.controller.summary());
      if (request.method === 'POST' && path === '/controller') {
        const body = await request.json().catch(() => null);
        if (typeof body?.threadId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.threadId)) return problem('A valid Desktop controller thread ID is required.');
        await this.controller.installHelper();
        const status = this.controller.configure(body.threadId); this.store.publish();
        return status === 200 ? json(this.controller.summary()) : problem('A valid Desktop controller thread ID is required.');
      }
      if (request.method === 'GET' && path === '/master') return json({ ...this.master.summary(), host: await this.master.probe() });
      if (request.method === 'POST' && path === '/master') {
        const body = await request.json().catch(() => null);
        await this.controller.installHelper();
        const status = this.master.configure(body);
        return status === 200 ? json(this.master.summary()) : problem('Invalid master configuration.', status);
      }
      if (request.method === 'POST' && path === '/master/verify') {
        const body = await request.json().catch(() => null); const status = this.master.verify(body?.jobId);
        return status === 200 ? json(this.master.summary()) : problem('A completed delayed native-answer proof is required.', status);
      }
      if (request.method === 'POST' && path === '/clear') { this.master.release(); this.store.clear(); return json({ cleared: true }); }
      if (request.method === 'POST' && path === '/network/enable') return json(await this.network.enable(this.localPort + 1));
      if (request.method === 'POST' && path === '/network/disable') { await this.network.disable(this.localPort + 1); return json(await this.network.status()); }
      const match = /^\/integrations\/([a-z]+)\/(enable|disable|uninstall)$/.exec(path);
      if (request.method === 'POST' && match && isHarness(match[1])) {
        const harness = match[1];
        if (match[2] !== 'enable') { this.master.release(harness); this.store.release(harness); }
        await this.integrations.change(harness, match[2] as 'enable' | 'disable' | 'uninstall');
        this.store.publish(); return json({ harnesses: this.integrations.detected() });
      }
      return problem('Not found.', 404);
    } catch (error) { return problem(error instanceof Error ? error.message : 'Relay operation failed.', 409); }
  }
  private async ingress(request: Request, path: string) {
    if (!constantTimeEqual(request.headers.get('Authorization') ?? '', `Bearer ${this.integrations.state.token}`)) return problem('Invalid integration token.', 401);
    if (request.method !== 'POST') return problem('POST required.', 405);
    const raw = await request.text();
    if (Buffer.byteLength(raw) > 1024 * 1024) return problem('Event too large.', 413);
    let input: any;
    try { input = JSON.parse(raw); } catch { return problem('Invalid JSON.'); }
    if (!object(input)) return problem('Invalid event.');
    const masterAction = /^\/ingress\/master\/([a-f0-9-]{36})\/(read|claim|submitting|sent|blocked|uncertain|finished)$/.exec(path);
    if (masterAction) {
      const result = this.master.operate(masterAction[1]!, masterAction[2]!, input);
      return result.status === 200 ? json(result.body) : problem('Master job is unavailable or stale.', result.status);
    }
    const jobAction = /^\/ingress\/controller\/([a-f0-9-]{36})\/(read|claim|sent|complete|blocked|stale)$/.exec(path);
    if (jobAction) {
      const result = this.controller.operate(jobAction[1]!, jobAction[2]!, input);
      return result.status === 200 ? json(result.body) : problem('Controller job is unavailable or stale.', result.status);
    }
    if (path === '/ingress/codex/context') {
      if (!this.integrations.state.enabled.codex) return problem('Integration disabled.', 409);
      const context = codexContextOf(input);
      if (!context) return problem('Invalid Codex context.');
      const event = this.store.history.find(e => e.harness === 'codex' && e.questions?.length &&
        e.sessionId === context.sessionId && e.payload.turn_id === context.turnId && e.payload.tool_use_id === context.toolCallId);
      if (!event) return problem('The original question was not found.', 404);
      // First verified capture wins. Context cannot create questions, count messages, or change delivery.
      if (!event.context) { event.context = context; this.store.publish(); }
      return json({ accepted: true }, 202);
    }
    const hookHarness = path.replace('/ingress/', '');
    if (isHookHarness(hookHarness)) {
      if (!this.integrations.state.enabled[hookHarness]) return problem('Integration disabled.', 409);
      const event = hookObservation(hookHarness, input);
      if (!event) return problem('Invalid harness hook.');
      const saved = this.store.add(event); this.master.observe(saved); this.controller.observe(saved); this.store.publish(); return json({ accepted: true }, 202);
    }
    if (!this.integrations.state.enabled.deepseek) return problem('Integration disabled.', 409);
    if (path === '/ingress/deepseek/events') {
      if (typeof input.sessionId !== 'string' || !object(input.event) || typeof input.event.type !== 'string' ||
          !Number.isInteger(input.event.seq)) return problem('Invalid DeepSeek session event.');
      this.contextCache.observe(input);
      this.contextCache.update(this.store.history, input.sessionId);
      if (!this.store.history.some(event => event.harness === 'deepseek' && event.sessionId === input.sessionId &&
          object(event.payload.event) && event.payload.event.seq === input.event.seq)) {
        this.store.add({ harness: 'deepseek', sessionId: input.sessionId, type: input.event.type, payload: input });
      }
      this.store.observeDeepSeek(input);
      // Native receipts and call identities update existing cards without incrementing counters.
      this.store.publish();
      return json({ accepted: true }, 202);
    }
    if (path === '/ingress/deepseek/settlements') {
      if (typeof input.relayId !== 'string' || !['dashboard', 'desktop', 'canceled'].includes(input.outcome)) return problem('Invalid settlement.');
      const status = this.store.settle(input.relayId, input.outcome);
      return status === 204 ? new Response(null, { status }) : problem('This request cannot accept that settlement.', status);
    }
    if (path === '/ingress/deepseek/questions') {
      const questions = questionsOf(input.questions);
      if (!questions || typeof input.sessionId !== 'string' || !input.sessionId ||
        typeof input.relayId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.relayId)) return problem('Invalid native questions.');
      if (request.signal.aborted || this.store.pending.size >= 32 || this.store.history.some(e => e.payload.relayId === input.relayId)) return problem('Request is closed, duplicated, or busy.', 409);
      const event = this.store.add({ harness: 'deepseek', sessionId: input.sessionId, type: 'questions.requested',
        payload: input, questions, answerStatus: 'pending' });
      this.store.bindNativeQuestion(event);
      this.contextCache.attach(event); this.store.publish();
      const answers = await this.store.wait(event, request.signal);
      return answers ? json({ answers }) : problem('The native question connection closed.', 409);
    }
    return problem('Not found.', 404);
  }
  stop() { this.connections.stop(); this.master.release(); this.store.release(); this.unsubscribe?.(); void this.server?.stop(true); }
}
