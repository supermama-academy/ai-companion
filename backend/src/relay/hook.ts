import { readFile } from 'node:fs/promises';
import { isHookHarness, type HookHarness } from './catalog';
import { hookObservation } from './observations';

/** Packaged observer only: no question waits, input rewrites, context, or tool replacement. */
export async function runRelayHook() {
  let harness: HookHarness = 'codex';
  let input: any;
  try {
    const args = process.argv;
    if (args.includes('--harness')) {
      const value = args[args.indexOf('--harness') + 1];
      if (!isHookHarness(value)) return;
      harness = value;
    }
    input = await Bun.stdin.json();
    const path = args[args.indexOf('--connection') + 1];
    if (!path || !args.includes('--connection')) return;
    const connection = JSON.parse(await readFile(path, 'utf8'));
    if (!connection.enabled?.[harness] || !hookObservation(harness, input) ||
      !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535 ||
      !/^[a-f0-9]{64}$/.test(connection.token)) return;
    const response = await fetch(`http://127.0.0.1:${connection.port}/api/v1/relay-admin/ingress/${harness}`, {
      method: 'POST', headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input), signal: AbortSignal.timeout(1000), redirect: 'error',
    });
    await response.body?.cancel();
  } catch { /* An observer must never interrupt the harness. */ }
  finally {
    // Antigravity expects a neutral JSON decision; other hooks exit silently.
    if (harness === 'antigravity') process.stdout.write(JSON.stringify(
      ['PreToolUse', 'Stop'].includes(input?.hookEventName) ? { decision: 'allow' } : {}) + '\n');
  }
}
if (import.meta.main) await runRelayHook();
