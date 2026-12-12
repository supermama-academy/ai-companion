import { hostname } from 'node:os';
import { constantTimeEqual } from '../auth';
import { object, questionsOf } from './protocol';
import { isHarness, isHookHarness } from './catalog';
import { hookObservation } from './observations';
import { Integrations } from './integrations';
import { RelayStore } from './store';
import { RelayNetwork } from './tailscale';

const prefix = '/api/v1/relay';
const allowedOrigins = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost:5190',
  'http://127.0.0.1:5190', 'https://relay.supermama.academy']);
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
const problem = (message: string, status = 400) => json({ error: message, message }, status);

export class RelayRuntime {
  readonly integrations: Integrations;
  readonly store: RelayStore;
  readonly network: RelayNetwork;
  private server?: Bun.Server<undefined>;
  private unsubscribe?: () => void;
  constructor(root: string, readonly localPort: number) {
    this.integrations = new Integrations(root, localPort);
    this.store = new RelayStore(this.integrations.directory);
    this.network = new RelayNetwork(this.integrations.directory);
  }
  snapshot() {
    return { version: 1, companion: { id: this.integrations.state.id, name: hostname() },
      harnesses: this.integrations.detected().map(h => ({ ...h, eventsObserved: this.store.history.some(e => e.harness === h.id) })), history: this.store.history };
  }
  start() {
    this.server = Bun.serve<undefined>({ hostname: '127.0.0.1', port: this.localPort + 1,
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
          if (server.upgrade(request)) return;
          return problem('WebSocket required.', 400);
        }
        const response = await this.remote(request);
        for (const [key, value] of headers) response.headers.set(key, value);
        return response;
      },
      websocket: {
        idleTimeout: 0,
        open: socket => { socket.subscribe('relay'); socket.send(JSON.stringify(this.snapshot())); },
        message: socket => socket.close(1008, 'Use the answer endpoint.'),
      },
    });
    void this.network.restore(this.localPort + 1).catch(() => console.warn('[relay] Open Agents to restore the private connection.'));
    this.unsubscribe = this.store.subscribe(() => this.server?.publish('relay', JSON.stringify(this.snapshot())));
  }
  async remote(request: Request) {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && (path === `${prefix}/snapshot` || path === `${prefix}/identity`)) return json(this.snapshot());
    const match = new RegExp(`^${prefix}/requests/([a-f0-9-]+)/answers$`).exec(path);
    if (request.method === 'POST' && match) {
      if (!request.headers.get('Content-Type')?.startsWith('application/json')) return problem('Send JSON.', 415);
      const body = await request.json().catch(() => null);
      const status = this.store.answer(match[1]!, body?.answers);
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
      if (request.method === 'GET' && path === '/status') return json({ ...this.snapshot(), network: await this.network.status() });
      if (request.method === 'POST' && path === '/clear') { this.store.clear(); return json({ cleared: true }); }
      if (request.method === 'POST' && path === '/network/enable') return json(await this.network.enable(this.localPort + 1));
      if (request.method === 'POST' && path === '/network/disable') { await this.network.disable(this.localPort + 1); return json(await this.network.status()); }
      const match = /^\/integrations\/([a-z]+)\/(enable|disable|uninstall)$/.exec(path);
      if (request.method === 'POST' && match && isHarness(match[1])) {
        const harness = match[1];
        if (match[2] !== 'enable') this.store.release(harness);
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
    const hookHarness = path.replace('/ingress/', '');
    if (isHookHarness(hookHarness)) {
      if (!this.integrations.state.enabled[hookHarness]) return problem('Integration disabled.', 409);
      const event = hookObservation(hookHarness, input);
      if (!event) return problem('Invalid harness hook.');
      this.store.add(event); return json({ accepted: true }, 202);
    }
    if (!this.integrations.state.enabled.deepseek) return problem('Integration disabled.', 409);
    if (path === '/ingress/deepseek/events') {
      if (typeof input.sessionId !== 'string' || !object(input.event) || typeof input.event.type !== 'string' ||
          !Number.isInteger(input.event.seq)) return problem('Invalid DeepSeek session event.');
      if (!this.store.history.some(event => event.harness === 'deepseek' && event.sessionId === input.sessionId &&
          object(event.payload.event) && event.payload.event.seq === input.event.seq)) {
        this.store.add({ harness: 'deepseek', sessionId: input.sessionId, type: input.event.type, payload: input });
      }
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
      const answers = await this.store.wait(event, request.signal);
      return answers ? json({ answers }) : problem('The native question connection closed.', 409);
    }
    return problem('Not found.', 404);
  }
  stop() { this.store.release(); this.unsubscribe?.(); void this.server?.stop(true); }
}
