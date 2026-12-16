import { test, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RelayStore } from '../src/relay/store';
import { RelayDevices } from '../src/relay/devices';
const base = resolve(import.meta.dir, '../../../temp/relay-tests'); mkdirSync(base, { recursive: true });
function fixture(run: (root: string) => void) { const root = mkdtempSync(join(base, 'pair-')); try { run(root); } finally { rmSync(root, { recursive: true, force: true }); } }
test('only terminal completion correlates the final text from the same native turn', () => fixture(root => {
  const store = new RelayStore(root);
  const event = (type: string, turn: number, extra = {}) => store.add({ harness: 'deepseek', sessionId: 's', type, payload: { event: { type, data: { turn, ...extra } } } });
  event('assistant/message', 1, { message: { content: [{ type: 'text', text: 'Wrong turn' }] } });
  expect(event('assistant/message', 2, { message: { content: [{ type: 'text', text: 'Jade and Birch' }] } }).kind).toBeUndefined();
  expect(event('turn/end', 2, { reason: { kind: 'completed' } }).message).toBe('Jade and Birch');
  expect(event('turn/end', 3, { reason: { kind: 'canceled' } }).kind).toBeUndefined();
}));
test('unique counters survive replay, history clearing and restart', () => fixture(root => {
  const store = new RelayStore(root);
  const input = { harness: 'codex' as const, sessionId: 's', type: 'Stop', payload: { turn_id: 'original-turn', last_assistant_message: 'Done' } };
  store.add(input); store.add(input); expect(store.counters.codex).toBe(1);
  store.clear(); store.add(input); expect(store.counters.codex).toBe(1);
  const restarted = new RelayStore(root); restarted.add(input); expect(restarted.counters.codex).toBe(1);
  restarted.add({ ...input, payload: { ...input.payload, turn_id: 'next-turn' } }); expect(restarted.counters.codex).toBe(2);
}));
test('device registration is identity-bound; multiple sockets and restart preserve honest presence', () => fixture(root => {
  const registry = new RelayDevices(root, () => {}), id = crypto.randomUUID();
  expect(registry.register({ id, name: 'iPad', platform: 'ios' }, 'owner')).toBe(200);
  expect(registry.list()[0]?.online).toBe(false);
  expect(registry.register({ id, name: 'Other', platform: 'ios' }, 'other')).toBe(403);
  registry.connected(id); registry.connected(id); registry.disconnected(id); expect(registry.list()[0]?.online).toBe(true);
  expect(new RelayDevices(root, () => {}).list()[0]?.online).toBe(false);
  registry.disconnected(id); expect(registry.list()[0]?.online).toBe(false);
  expect(registry.register({ id: 'bad', name: 'iPad', platform: 'ios' }, 'owner')).toBe(400);
}));
