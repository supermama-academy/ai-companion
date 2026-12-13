import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { hookConfiguration } from '../src/relay/hook-config';
import { hookObservation } from '../src/relay/observations';
import { discoverApplications } from '../src/relay/discovery';
import { RelayRuntime } from '../src/relay';
import { RelayStore } from '../src/relay/store';

const base = resolve(import.meta.dir, '../../../temp/relay-tests');
mkdirSync(base, { recursive: true });
const roots: string[] = [];
function directory() { const dir = mkdtempSync(join(base, 'observer-')); roots.push(dir); return dir; }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('hook install is idempotent and uninstall preserves unrelated configuration', () => {
  const original = { enabledPlugins: { unrelated: true }, hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'other-observer' }] }] } };
  for (const harness of ['codex', 'claude', 'qoder'] as const) {
    const installed = hookConfiguration(original, harness, 'owned-observer', true);
    expect(hookConfiguration(installed, harness, 'owned-observer', true)).toEqual(installed);
    expect(hookConfiguration(installed, harness, 'owned-observer', false)).toEqual(original);
    expect(original.hooks.PreToolUse[0]!.hooks[0]!.command).toBe('other-observer');
  }
  const anti = { other: { Stop: [{ type: 'command', command: 'other' }] } };
  const installed = hookConfiguration(anti, 'antigravity', 'owned-observer', true);
  expect(hookConfiguration(installed, 'antigravity', 'owned-observer', true)).toEqual(installed);
  expect(hookConfiguration(installed, 'antigravity', 'owned-observer', false)).toEqual(anti);
  expect(() => hookConfiguration({ 'agent-relay': { Stop: [{ command: 'foreign' }] } }, 'antigravity', 'owned-observer', true)).toThrow();
  expect(() => hookConfiguration({ hooks: { Stop: 'invalid' } }, 'qoder', 'owned-observer', true)).toThrow();
});

test('native question observations preserve IDs and complete raw payload without creating answer requests', async () => {
  const relay = new RelayRuntime(directory(), 38000);
  relay.integrations.state.enabled.antigravity = true;
  const payload = { conversationId: 'original-session', hookEventName: 'PreToolUse', stepIdx: 7,
    toolCall: { id: 'original-call', name: 'ask_question', args: { questions: [{ id: 'native-question', question: 'Pick', options: ['Jade', 'Amber'] }] } } };
  const event = hookObservation('antigravity', payload)!;
  expect(event.sessionId).toBe('original-session');
  expect(event.questions?.[0]?.id).toBe('native-question');
  expect(event.payload).toBe(payload);
  const request = new Request('http://127.0.0.1/api/v1/relay-admin/ingress/antigravity', { method: 'POST',
    headers: { Authorization: 'Bearer ' + relay.integrations.state.token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  expect((await relay.admin(request)).status).toBe(202);
  expect(relay.store.pending.size).toBe(0);
  expect(relay.store.history[0]?.answerStatus).toBeUndefined();
  expect(relay.store.answer(relay.store.history[0]!.id, { 'native-question': { selected: [0] } })).toBe(409);
  expect(hookObservation('qoder', { session_id: '', hook_event_name: 'Stop' })).toBeUndefined();
  expect(hookObservation('claude', { session_id: 's', hook_event_name: 'unknown' })).toBeUndefined();
  relay.stop();
});

test('renamed macOS app is discovered by bundle ID rather than filename', () => {
  const root = directory(); const contents = join(root, 'Renamed AI.app', 'Contents'); mkdirSync(contents, { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.openai.codex</string><key>CFBundleShortVersionString</key><string>test-version</string></dict></plist>');
  const app = discoverApplications([root])[0]!;
  expect(app.bundleId).toBe('com.openai.codex'); expect(app.version).toBe('test-version');
  expect(app.path).toEndWith('Renamed AI.app');
});

test('Codex sync and async questions render from native hook payloads and restored history without claiming a reply channel', () => {
  const root = directory();
  const asyncPayload = { session_id: 'desktop', hook_event_name: 'PreToolUse', tool_name: 'request_user_input_async', tool_use_id: 'native-call',
    tool_input: { questions: [{ title: 'Choose a direction', options: ['Code', 'Explain', 'Plan'] }] } };
  const observed = hookObservation('codex', asyncPayload)!;
  expect(observed.questions?.[0]).toMatchObject({ id: '0', question: 'Choose a direction', options: [{ label: 'Code' }, { label: 'Explain' }, { label: 'Plan' }] });
  expect(observed.payload).toBe(asyncPayload);
  const sync = hookObservation('codex', { ...asyncPayload, tool_name: 'request_user_input', tool_input: {
    questions: [{ id: 'native-id', header: 'Direction', question: 'Where next?', options: [{ label: 'Code', description: 'Work in the repo' }] }] } })!;
  expect(sync.questions?.[0]?.id).toBe('native-id');
  const store = new RelayStore(root);
  const saved = store.add({ harness: 'codex', sessionId: 'desktop', type: 'PreToolUse', payload: asyncPayload });
  const restored = new RelayStore(root);
  expect(restored.history[0]?.id).toBe(saved.id);
  expect(restored.history[0]?.questions).toEqual(observed.questions);
  expect(restored.history[0]?.answerStatus).toBeUndefined();
  expect(restored.answer(saved.id, { '0': { selected: [0] } })).toBe(409);
  expect(restored.pending.size).toBe(0);
});

test('Antigravity observer returns only a neutral decision when daemon is unavailable', async () => {
  const root = directory();
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(null, { status: 503 }) });
  const path = join(root, 'connection.json');
  writeFileSync(path, JSON.stringify({ enabled: { antigravity: true }, port: server.port, token: 'a'.repeat(64) }));
  try {
    const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/relay/hook.ts'), '--harness', 'antigravity', '--connection', path], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    child.stdin.write(JSON.stringify({ conversationId: 'session', hookEventName: 'PreToolUse', toolCall: { name: 'ask_question', args: {} } })); child.stdin.end();
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0); expect(JSON.parse(output)).toEqual({ decision: 'allow' });
    expect(await new Response(child.stderr).text()).toBe('');
  } finally { await server.stop(true); }
});
