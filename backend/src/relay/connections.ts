import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveJson } from './integrations';
import type { RelayDevices } from './devices';

type Intent = { key: string; action: 'show' | 'dismiss' | 'baseline'; feature: string; threadId: string; title?: string; body?: string; target: Record<string, string> };
type Frame = { cursor: string; payload: any; notifications: Intent[] };
type Lease = { owner: string; deviceId: string; ack: number; online: boolean; close: () => void };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

/** Shared connection protocol. Feature producers translate their domain to opaque
 * snapshots and generic notification intents; native receivers never parse tools. */
export class CompanionConnections {
  private file: string;
  private sequence = 0;
  private frames: Frame[] = [];
  private previous: any;
  private encoded = '';
  private listeners = new Set<(frame: Frame) => void>();
  private leases = new Map<string, Lease>();
  constructor(root: string, private snapshot: () => any, private devices: RelayDevices) {
    this.file = join(root, 'connection-events.json');
    try {
      if (existsSync(this.file)) {
        const stored = JSON.parse(readFileSync(this.file, 'utf8'));
        if (Number.isSafeInteger(stored.sequence) && Array.isArray(stored.frames)) {
          this.sequence = stored.sequence; this.frames = stored.frames;
          this.previous = this.frames.at(-1)?.payload; this.encoded = JSON.stringify(this.previous) ?? '';
        }
      }
    } catch { /* A corrupt replay cache cannot become conversation authority. */ }
  }
  private view() {
    const s = this.snapshot();
    return { version: s.version, companion: s.companion, harnesses: s.harnesses, history: (s.activity ?? s.history).filter((e: any) => ['question', 'completed'].includes(e.kind)) };
  }
  private intent(e: any, action: Intent['action']): Intent {
    const s = this.previous ?? this.snapshot();
    const name = s.harnesses.find((h: any) => h.id === e.harness)?.name ?? e.harness;
    return { key: e.id, action, feature: 'relay', threadId: e.harness,
      title: `${name} · ${s.companion.name}`, body: String(e.questions?.[0]?.question || e.message || 'Turn complete').slice(0, 240),
      target: { harness: e.harness, eventId: e.id, sessionId: e.sessionId } };
  }
  changed() {
    const payload = this.view(), encoded = JSON.stringify(payload);
    if (encoded === this.encoded) return;
    const old = new Map<string, any>((this.previous?.history ?? []).map((e: any) => [e.id, e]));
    const notifications: Intent[] = [];
    for (const e of payload.history) {
      const active = e.kind !== 'question' || !e.answerStatus || e.answerStatus === 'pending';
      if (!active) notifications.push(this.intent(e, 'dismiss'));
      else if (!old.has(e.id)) notifications.push(this.intent(e, 'show'));
    }
    this.previous = payload; this.encoded = encoded;
    const frame = { cursor: String(++this.sequence), payload, notifications };
    this.frames.push(frame);
    while (this.frames.length > 1 && (this.frames.length > 128 || Buffer.byteLength(JSON.stringify(this.frames)) > 4 * 1024 * 1024)) this.frames.shift();
    saveJson(this.file, { sequence: this.sequence, frames: this.frames });
    for (const listener of this.listeners) listener(frame);
  }
  async handle(request: Request): Promise<Response | undefined> {
    const url = new URL(request.url), path = url.pathname, base = '/api/v1/companion';
    if (!path.startsWith(base + '/')) return;
    const owner = request.headers.get('Tailscale-User-Login');
    if (!owner) return json({ error: 'Connect through Tailscale Serve.' }, 401);
    if (path === base + '/identity' && request.method === 'GET') return json({ version: 1, companion: this.snapshot().companion,
      features: [{ id: 'relay', apiPrefix: '/api/v1/relay' }], transport: 'sse', heartbeatSeconds: 30, staleSeconds: 75 });
    if (path === base + '/devices/register' && request.method === 'POST') {
      const body = await request.json().catch(() => null), status = this.devices.register(body, owner);
      return json(status === 200 ? { registered: true } : { error: 'Device registration refused.' }, status);
    }
    const ack = new RegExp(`^${base}/connections/([a-f0-9-]{36})/ack$`).exec(path);
    if (ack && request.method === 'POST') {
      const lease = this.leases.get(ack[1]!);
      if (!lease || lease.owner !== owner) return json({ error: 'Connection expired.' }, 409);
      const body = await request.json().catch(() => null);
      if (!/^\d+$/.test(body?.cursor ?? '') || Number(body.cursor) > this.sequence) return json({ error: 'Invalid cursor.' }, 400);
      lease.ack = Date.now();
      if (!lease.online) { lease.online = true; this.devices.connected(lease.deviceId); }
      else this.devices.acknowledged(lease.deviceId);
      return json({ acknowledged: true });
    }
    if (path !== base + '/events' || request.method !== 'GET') return json({ error: 'Not found.' }, 404);
    const deviceId = url.searchParams.get('deviceId') ?? '', features = url.searchParams.get('features');
    if (!this.devices.owns(deviceId, owner)) return json({ error: 'Register this installation first.' }, 403);
    if (features !== 'relay') return json({ error: 'Feature unavailable.' }, 400);
    this.changed();
    const connectionId = crypto.randomUUID(), since = request.headers.get('Last-Event-ID') || url.searchParams.get('cursor') || '';
    let clean = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        let closed = false, timer: ReturnType<typeof setInterval> | undefined;
        const send = (type: string, frame?: Frame) => {
          if (closed) return;
          try { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ version: 1, type, connectionId, feature: 'relay', ...frame, cursor: frame?.cursor ?? String(this.sequence) })}\n\n`)); }
          catch { clean(); }
        };
        const listener = (frame: Frame) => send('event', frame);
        const lease: Lease = { owner, deviceId, ack: Date.now(), online: false, close: () => clean() };
        clean = () => {
          if (closed) return; closed = true; clearInterval(timer); this.listeners.delete(listener); this.leases.delete(connectionId);
          request.signal.removeEventListener('abort', clean);
          if (lease.online) this.devices.disconnected(deviceId);
          try { controller.close(); } catch {}
        };
        this.leases.set(connectionId, lease); this.listeners.add(listener); request.signal.addEventListener('abort', clean, { once: true });
        const current = this.frames.at(-1)!;
        const position = this.frames.findIndex(f => f.cursor === since);
        if (since && position >= 0) {
          const merged = new Map<string, Intent>();
          for (const f of this.frames.slice(position + 1)) for (const n of f.notifications) merged.set(n.key, n);
          send('event', { ...current, notifications: [...merged.values()] });
        } else send(since ? 'reset' : 'snapshot', { ...current, notifications: current.payload.history.map((e: any) => this.intent(e, 'baseline')) });
        // Explicitly approved transport health timer; never a business-event poll.
        timer = setInterval(() => { if (Date.now() - lease.ack > 75000) clean(); else send('heartbeat'); }, 30000);
        if (request.signal.aborted) clean();
      }, cancel: () => clean(),
    });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
  }
  stop() { for (const lease of [...this.leases.values()]) lease.close(); this.listeners.clear(); }
}
