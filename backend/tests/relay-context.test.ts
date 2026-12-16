import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseCodexContext, readCodexContext, HEADER_BYTES, TAIL_BYTES } from '../src/relay/codex-context';
import { DeepSeekContextCache } from '../src/relay/deepseek-context';
import { RelayRuntime } from '../src/relay';
import { RelayStore } from '../src/relay/store';
import type { RelayEvent } from '../src/relay/protocol';
const hook = { session_id: 'session', turn_id: 'turn', tool_use_id: 'call', tool_name: 'request_user_input' };
const meta = { type: 'session_meta', payload: { id: 'session', session_id: 'session', cwd: '/workspace', git: { branch: 'feature', repository_url: 'secret' } } };
const call = { type: 'response_item', payload: { type: 'function_call', name: hook.tool_name, call_id: 'call', internal_chat_message_metadata_passthrough: { turn_id: 'turn' } } };
const msg = (id: string, role = 'user', text = 'Human text', source = 'user') => ({ type: 'response_item', payload: {
  type: 'message', id, role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
  internal_chat_message_metadata_passthrough: { turn_id: 'turn', create_time: 1797345045, content_item_kinds: [source === 'user' ? 'user.text' : 'agents_md.instructions'], content_item_metadata: [{ provenance: { type: source } }] },
} });
const jsonl = (...items: any[]) => Buffer.from(items.map(x => JSON.stringify(x)).join('\n') + '\n');
const root = () => { const base = resolve(import.meta.dir, '../../../temp/relay-tests'); mkdirSync(base, { recursive: true }); return mkdtempSync(join(base, 'context-')); };

test('Codex: native identity and call/turn position are mandatory; provenance filters blocks, reasoning and duplicate records', () => {
  const mixed = msg('mixed'); mixed.payload.content.push({ type: 'input_text', text: 'injected' });
  const bytes = jsonl(meta, msg('injected', 'user', 'workspace instructions', 'agents_md'), msg('unknown', 'user', 'not human', 'harness'),
    msg('1'), msg('1'), mixed, { ...msg('analysis', 'assistant', 'Hidden reasoning'), payload: { ...msg('analysis', 'assistant', 'Hidden reasoning').payload, phase: 'analysis' } }, { type: 'response_item', payload: { type: 'reasoning', text: 'private' } }, msg('assistant', 'assistant', 'Visible reply'), call, msg('later'));
  const context = parseCodexContext(bytes, bytes, hook)!;
  expect(context.messages.map(m => m.text)).toEqual(['Human text', 'Human text', 'Visible reply']);
  expect(context.messages[0]!.timestamp).toBe('2026-12-15T14:30:45.000Z');
  expect(context.workspace).toBe('/workspace'); expect(context.branch).toBe('feature');
  expect(JSON.stringify(context)).not.toContain('secret');
  for (const wrong of [{ session_id: 'other' }, { turn_id: 'other' }, { tool_use_id: 'other' }]) expect(parseCodexContext(bytes, bytes, { ...hook, ...wrong })).toBeUndefined();
  expect(parseCodexContext(jsonl({ ...meta, payload: { id: 'session' } }), bytes, hook)).toBeUndefined();
});

test('Codex: partial writes, unsupported formats, last-four and excerpt truncation', () => {
  const full = jsonl(meta, ...Array.from({ length: 6 }, (_, i) => msg(String(i), 'user', 'x'.repeat(2200))), call);
  const context = parseCodexContext(full, Buffer.concat([full, Buffer.from('{"type":"response_item"')]), hook)!;
  expect(context.messages).toHaveLength(4); expect(context.messagesTruncated).toBe(true);
  expect(context.messages.every(m => m.text.length === 2000 && m.truncated)).toBe(true);
  expect(parseCodexContext(full, jsonl({ type: 'event_msg', payload: call.payload }), hook)).toBeUndefined();
  expect(parseCodexContext(full, Buffer.from(JSON.stringify(call)), hook)).toBeUndefined();
});

test('Codex: bounded header/tail, unavailable files and abort budget', async () => {
  const directory = root();
  try {
    const path = join(directory, 'session.jsonl');
    const bytes = Buffer.concat([jsonl(meta), Buffer.alloc(2 * TAIL_BYTES, ' '), Buffer.from('\n'), jsonl(msg('tail'), call)]);
    writeFileSync(path, bytes);
    const context = await readCodexContext({ ...hook, transcript_path: path }, AbortSignal.timeout(500));
    expect(context?.messages.map(m => m.id)).toEqual(['tail']); expect(context?.windowTruncated).toBe(true);
    writeFileSync(path, Buffer.concat([Buffer.alloc(HEADER_BYTES + 1, ' '), Buffer.from('\n'), jsonl(meta, call)]));
    expect(await readCodexContext({ ...hook, transcript_path: path }, AbortSignal.timeout(500))).toBeUndefined();
    expect(await readCodexContext({ ...hook, transcript_path: join(directory, 'missing.jsonl') }, AbortSignal.timeout(500))).toBeUndefined();
    expect(await readCodexContext({ ...hook, transcript_path: path }, AbortSignal.abort())).toBeUndefined();
    expect(await readCodexContext({ ...hook, transcript_path: directory }, AbortSignal.timeout(500))).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

const native = (seq: number, type: string, data: any) => ({ sessionId: 'dsh', workspace: '/native/workspace', event: { seq, type, time: 1797345045630, data } });
const human = (text = 'Original human prompt', kind = 'user', id = 'human') => ({ id, role: 'user', source: { kind }, content: [{ type: 'text', text }] });
const card = (seq?: number): RelayEvent => ({ id: crypto.randomUUID(), receivedAt: new Date().toISOString(), harness: 'deepseek', sessionId: 'dsh', type: 'questions.requested',
  payload: { workspace: '/native/workspace', ...(seq !== undefined && { contextThroughSeq: seq }) }, questions: [{ id: 'q', question: 'Pick' }], answerStatus: 'pending' });

test('DeepSeek: questions may overtake event forwarding; boundary freezes native title/text and excludes later replies', () => {
  const directory = root();
  try {
    const cache = new DeepSeekContextCache(directory); const question = card(5);
    cache.attach(question); expect(question.context?.boundaryPending).toBe(true);
    cache.observe(native(1, 'user/message', human())); cache.update([question], 'dsh');
    cache.observe(native(2, 'user/message', human('injected', 'runtime-context', 'injected')));
    cache.observe(native(3, 'session/title', { title: 'Actual native title' }));
    cache.observe(native(4, 'assistant/message', { turn: 1, message: { id: 'assistant', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'reasoning', text: 'private' }, { type: 'tool-call' }] } }));
    cache.observe(native(5, 'tool/call', { name: 'ask_user_question' })); cache.update([question], 'dsh');
    expect(question.context?.boundaryPending).toBeUndefined(); expect(question.context?.title).toBe('Actual native title');
    expect(question.context?.messages.map(m => m.text)).toEqual(['Original human prompt']);
    expect(question.context?.messages[0]!.timestamp).toBe('2026-12-15T14:30:45.630Z');
    const frozen = JSON.stringify(question.context);
    cache.observe(native(6, 'assistant/message', { turn: 1, message: { id: 'later', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: 'Later answer' }] } }));
    cache.observe(native(7, 'session/title', { title: 'Later title' })); cache.update([question], 'dsh');
    expect(JSON.stringify(question.context)).toBe(frozen);
    const delayed = card(5); cache.attach(delayed); expect(delayed.context?.title).toBe('Actual native title');
    expect(delayed.context?.messages.map(m => m.text)).toEqual(['Original human prompt']);
    const legacy = card(); expect(cache.attach(legacy)).toBe(false); expect(legacy.context).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('DeepSeek: reduced cache persists independently of raw history; source filtering, duplicate text IDs and bounded records', () => {
  const directory = root();
  try {
    const cache = new DeepSeekContextCache(directory);
    cache.observe(native(1, 'session/title', { title: 'Native title' }));
    cache.observe(native(2, 'user/message', human()));
    cache.observe(native(3, 'user/message', human('duplicate replacement')));
    for (let seq = 4; seq < 220; seq++) cache.observe(native(seq, 'tool/call', {}));
    const restored = new DeepSeekContextCache(directory); const question = card(219); restored.attach(question);
    // Native ID replay must not replace a human message.
    expect(question.context?.messages[0]?.text).toBe('Original human prompt');
    expect(question.context?.title).toBe('Native title');
    const store = new RelayStore(directory); store.history = [question]; store.publish();
    expect(new RelayStore(directory).history[0]?.context).toEqual(question.context);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Codex local context ingress requires auth and exact existing IDs; no state or counter changes; idempotent persistence', async () => {
  const directory = root(); const relay = new RelayRuntime(directory, 38000); relay.integrations.state.enabled.codex = true;
  const request = (path: string, body: any, valid = true) => new Request('http://127.0.0.1/api/v1/relay-admin/ingress/' + path, {
    method: 'POST', headers: { Authorization: valid ? 'Bearer ' + relay.integrations.state.token : 'bad' }, body: JSON.stringify(body),
  });
  try {
    const context = parseCodexContext(jsonl(meta), jsonl(msg('human'), call), hook)!;
    expect((await relay.admin(request('codex/context', context, false))).status).toBe(401);
    expect((await relay.admin(request('codex/context', context))).status).toBe(404);
    await relay.admin(request('codex', { ...hook, hook_event_name: 'PreToolUse', tool_input: { questions: [{ id: 'q', question: 'Pick' }] } }));
    const count = relay.store.counters.codex; const event = relay.store.history[0]!; const state = event.answerStatus;
    expect((await relay.admin(request('codex/context', { ...context, turnId: 'wrong' }))).status).toBe(404);
    expect((await relay.admin(request('codex/context', { ...context, messages: [{ role: 'user' }] }))).status).toBe(400);
    expect((await relay.admin(request('codex/context', context))).status).toBe(202);
    expect((await relay.admin(request('codex/context', { ...context, workspace: '/overwrite' }))).status).toBe(202);
    expect(event.context).toEqual(context); expect(event.answerStatus).toBe(state); expect(relay.store.counters.codex).toBe(count); expect(relay.store.history).toHaveLength(1);
    expect(new RelayStore(relay.integrations.directory).history[0]?.context).toEqual(context);
  } finally { relay.stop(); rmSync(directory, { recursive: true, force: true }); }
});

test('DeepSeek HTTP boundary, answer and settlement remain independent; raw eviction cannot erase reduced native context', async () => {
  const directory = root(); const relay = new RelayRuntime(directory, 38000); relay.integrations.state.enabled.deepseek = true;
  const abort = new AbortController();
  const send = (path: string, body: any) => relay.admin(new Request('http://127.0.0.1/api/v1/relay-admin/ingress/deepseek/' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + relay.integrations.state.token }, body: JSON.stringify(body), signal: abort.signal,
  }));
  try {
    const relayId = crypto.randomUUID();
    const pending = send('questions', { sessionId: 'dsh', workspace: '/native/workspace', relayId, contextThroughSeq: 3,
      questions: [{ id: 'q', question: 'Pick', options: [{ label: 'Jade' }] }] });
    await new Promise(resolve => setTimeout(resolve, 5));
    const question = relay.store.history[0]!;
    await send('events', native(1, 'user/message', human()));
    await send('events', native(2, 'session/title', { title: 'Live native title' }));
    await send('events', native(3, 'tool/call', { name: 'ask_user_question' }));
    const frozen = JSON.stringify(question.context); const counter = relay.store.counters.deepseek;
    expect(question.context?.title).toBe('Live native title'); expect(question.context?.boundaryPending).toBeUndefined();
    expect(relay.store.answer(question.id, { q: { selected: [0] } })).toBe(202);
    expect(await (await pending).json()).toEqual({ answers: [{ id: 'q', selected: ['Jade'] }] });
    expect((await send('settlements', { relayId, outcome: 'dashboard' })).status).toBe(204);
    await send('events', native(4, 'user/message', human('Later follow-up', 'user', 'later')));
    expect(JSON.stringify(question.context)).toBe(frozen); expect(question.answerStatus).toBe('resolved');
    expect(relay.store.counters.deepseek).toBe(counter);
    relay.store.history = [question]; relay.store.publish();
    const restored = new RelayRuntime(directory, 38000);
    expect(restored.store.history[0]?.context).toEqual(question.context); restored.stop();
  } finally { abort.abort(); relay.stop(); rmSync(directory, { recursive: true, force: true }); }
});

test('packaged Codex helper forwards the exact native payload first, then only bounded verified context', async () => {
  const directory = root(); const received: { path: string; body: any }[] = [];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    received.push({ path: new URL(request.url).pathname, body: await request.json() }); return Response.json({ accepted: true }, { status: 202 });
  } });
  try {
    const path = join(directory, 'native.jsonl'); writeFileSync(path, jsonl(meta, msg('real'), call));
    const connection = join(directory, 'connection.json'); writeFileSync(connection, JSON.stringify({ enabled: { codex: true }, port: server.port, token: 'a'.repeat(64) }));
    const input = { ...hook, transcript_path: path, hook_event_name: 'PreToolUse', tool_input: { questions: [{ id: 'q', question: 'Pick' }] }, unrecognized_native_field: { preserved: true } };
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/relay/hook.ts'), '--connection', connection], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    child.stdin.write(JSON.stringify(input)); child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(received.map(r => r.path)).toEqual(['/api/v1/relay-admin/ingress/codex', '/api/v1/relay-admin/ingress/codex/context']);
    expect(received[0]!.body).toEqual(input); expect(received[1]!.body.messages[0].text).toBe('Human text');
    expect(await new Response(child.stdout).text()).toBe('');
  } finally { server.stop(true); rmSync(directory, { recursive: true, force: true }); }
});

test('Codex helper shares one 1.5-second deadline across raw forwarding and enrichment', async () => {
  const directory = root(); let requests = 0;
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    requests++; await request.text();
    if (requests === 1) { await new Promise(resolve => setTimeout(resolve, 900)); return Response.json({}, { status: 202 }); }
    return new Promise<Response>(() => {});
  } });
  try {
    const transcript = join(directory, 'native.jsonl'); writeFileSync(transcript, jsonl(meta, msg('real'), call));
    const connection = join(directory, 'connection.json'); writeFileSync(connection, JSON.stringify({ enabled: { codex: true }, port: server.port, token: 'a'.repeat(64) }));
    const start = performance.now();
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/relay/hook.ts'), '--connection', connection], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    child.stdin.write(JSON.stringify({ ...hook, transcript_path: transcript, hook_event_name: 'PreToolUse', tool_input: { questions: [{ id: 'q', question: 'Pick' }] } })); child.stdin.end();
    expect(await child.exited).toBe(0); expect(requests).toBe(2); expect(performance.now() - start).toBeLessThan(2300);
  } finally { server.stop(true); rmSync(directory, { recursive: true, force: true }); }
});
