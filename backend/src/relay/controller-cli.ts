import { readFile } from 'node:fs/promises';

/** Local authenticated job helper. The integration token never enters the controller prompt or stdout. */
export async function runRelayController() {
  const args = process.argv;
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  if (!args.includes('--connection') || !args.includes('--job')) throw Error('Connection and job required.');
  const connection = JSON.parse(await readFile(value('--connection')!, 'utf8'));
  const job = value('--job'), action = args.includes('--action') ? value('--action')! : 'read';
  if (!/^[a-f0-9-]{36}$/.test(job ?? '') || !['read','claim','sent','complete','blocked','stale','submitting','uncertain'].includes(action) ||
      !Number.isInteger(connection.port) || !/^[a-f0-9]{64}$/.test(connection.token)) throw Error('Invalid controller command.');
  const domain = args.includes('--relay-master') ? 'master' : 'controller';
  const body = action === 'read' ? {} : await Bun.stdin.json();
  const response = await fetch(`http://127.0.0.1:${connection.port}/api/v1/relay-admin/ingress/${domain}/${job}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: 'error',
  });
  if (!response.ok) throw Error(`Controller operation refused (${response.status}).`);
  process.stdout.write(await response.text() + '\n');
}
if (import.meta.main) await runRelayController();
