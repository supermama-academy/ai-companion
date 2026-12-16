import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import deepseekSource from './artifacts/deepseek.txt' with { type: 'text' };
import masterSource from './artifacts/master-host.txt' with { type: 'text' };
import { type Harness } from './protocol';
import { harnessIds, nativeAnswerSupport, type HookHarness } from './catalog';
import { hookConfiguration } from './hook-config';
import { discoverApplications } from './discovery';

export function saveJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  renameSync(path + '.tmp', path);
}
export async function command(args: string[], timeout = 120000) {
  const child = Bun.spawn(args, { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, PATH: `${process.env.PATH ?? ''}:/opt/homebrew/bin:/usr/local/bin` } });
  const timer = setTimeout(() => child.kill(), timeout);
  try {
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error((err || out || `Command exited ${code}`).slice(-1800));
    return out;
  } finally { clearTimeout(timer); }
}
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export class Integrations {
  readonly directory: string;
  readonly connectionPath: string;
  private statePath: string;
  private hooksPath: string;
  private home = homedir();
  private busy = false;
  state: { id: string; token: string; enabled: Record<Harness, boolean>; notes: Partial<Record<Harness, string>> };
  constructor(root: string, readonly port: number) {
    this.directory = join(root, 'relay');
    this.connectionPath = join(this.directory, 'connection.json');
    this.statePath = join(this.directory, 'settings.json');
    this.hooksPath = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json');
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.state = existsSync(this.statePath) ? JSON.parse(readFileSync(this.statePath, 'utf8')) : {
      id: crypto.randomUUID(), token: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex'),
      enabled: Object.fromEntries(harnessIds.map(id => [id, false])) as Record<Harness, boolean>, notes: {},
    };
    this.state.enabled = { ...Object.fromEntries(harnessIds.map(id => [id, false])), ...this.state.enabled };
    this.persist();
  }
  private persist() {
    saveJson(this.statePath, this.state);
    saveJson(this.connectionPath, { port: this.port, token: this.state.token, enabled: this.state.enabled });
  }
  dsh() {
    return Bun.which('dsh') || ['/opt/homebrew/bin/dsh', '/usr/local/bin/dsh',
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh'].find(existsSync);
  }
  detected() {
    const apps = discoverApplications(['/Applications', join(this.home, 'Applications')]);
    const definitions = [
      { id: 'deepseek', name: 'DeepSeek Harness', bundleId: 'com.deepseek.dsh', cli: this.dsh() },
      { id: 'codex', name: 'Codex', bundleId: 'com.openai.codex', cli: Bun.which('codex') || (existsSync(join(this.home, '.local/bin/codex')) ? join(this.home, '.local/bin/codex') : undefined) },
      { id: 'claude', name: 'Claude Desktop', bundleId: 'com.anthropic.claudefordesktop' },
      { id: 'antigravity', name: 'Antigravity', bundleId: 'com.google.antigravity' },
      { id: 'qoder', name: 'Qoder', bundleId: 'com.qoder.app' },
    ];
    return definitions.map(definition => {
      const id = definition.id as Harness;
      const app = apps.find(app => app.bundleId === definition.bundleId);
      return { id, name: definition.name, detected: !!app || !!definition.cli, installation: app,
        enabled: this.state.enabled[id], events: true, nativeAnswers: id === 'deepseek',
        integrationMethod: id === 'deepseek' ? 'plugin' : 'hooks',
        nativeAnswerStatus: nativeAnswerSupport[id].status, nativeAnswerReason: nativeAnswerSupport[id].reason,
        note: this.state.notes[id] };
    });
  }
  async change(harness: Harness, action: 'enable' | 'disable' | 'uninstall') {
    if (this.busy) throw Error('An integration change is already running.');
    this.busy = true;
    try {
      if (action === 'enable') {
        if (!this.detected().find(h => h.id === harness)?.detected) throw Error('Install this harness first.');
        if (harness === 'deepseek') await this.deepseek(true);
        else await this.installHooks(harness, true);
        this.state.enabled[harness] = true;
      } else {
        // Stop routing before uninstall so the native answerer can immediately take over.
        this.state.enabled[harness] = false; this.persist();
        if (harness === 'deepseek') { if (action === 'uninstall') await this.deepseek(false); }
        else await this.installHooks(harness, false);
      }
      this.persist();
    } finally { this.busy = false; }
  }
  private async installHooks(harness: HookHarness, enable: boolean) {
    const exe = join(this.directory, 'agent-relay-hook');
    if (enable) {
      const next = exe + '.next';
      if (process.execPath.endsWith('/bun')) {
        await command([process.execPath, 'build', '--compile', resolve(import.meta.dir, 'hook.ts'), '--outfile', next]);
      } else copyFileSync(process.execPath, next);
      chmodSync(next, 0o700); renameSync(next, exe);
    }
    const paths: Record<HookHarness, string> = {
      codex: this.hooksPath, claude: join(this.home, '.claude', 'settings.json'),
      antigravity: join(this.home, '.gemini', 'config', 'hooks.json'), qoder: join(this.home, '.qoder', 'settings.json'),
    };
    const path = paths[harness];
    const config = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    const hookCommand = `${quote(exe)} --relay-hook${harness === 'codex' ? '' : ' --harness ' + harness} --connection ${quote(this.connectionPath)}`;
    saveJson(path, hookConfiguration(config, harness, hookCommand, enable));
    this.state.notes[harness] = !enable ? 'Activity hooks disabled.' : harness === 'codex'
      ? 'Review and trust Agent Relay in Codex Settings → Hooks, then start a new session.'
      : harness === 'claude' ? 'Activity hooks installed for local Code sessions. Review Claude Code account access and start a fresh local session. Native replies are unavailable.'
      : `Activity hooks installed. Restart ${harness === 'qoder' ? 'Qoder' : 'Antigravity'} and start a fresh session. Native questions remain in the agent app.`;
  }
  private async deepseek(install: boolean) {
    const directory = join(this.directory, 'deepseek-plugin');
    const profileFile = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop', 'package.json');
    if (install && existsSync(profileFile) && existsSync(join(directory, 'index.js'))) {
      const packages = JSON.parse(readFileSync(profileFile, 'utf8')).dependencies ?? {};
      if (packages['@agent-relay/deepseek'] === `link:${directory}` && !packages['@local/agent-notifier-deepseek'] &&
          readFileSync(join(directory, 'index.js'), 'utf8') === deepseekSource &&
          existsSync(join(directory, 'master.js')) && readFileSync(join(directory, 'master.js'), 'utf8') === masterSource) {
        this.state.notes.deepseek = 'Integration enabled. Both answer forms stay available.';
        return;
      }
    }
    const cli = this.dsh();
    if (!cli) throw Error('Install the official dsh CLI to manage the Desktop plugin.');
    // DSH explicitly requires Desktop to be quit before profile package operations.
    if (process.platform === 'darwin') {
      const running = await command(['/usr/bin/pgrep', '-f', '^/Applications/DeepSeek Harness.app/Contents/MacOS/']).catch(() => '');
      if (running.trim()) throw Error('Quit DeepSeek Harness, then retry. Reopen it after installation.');
    }
    const dir = join(this.directory, 'deepseek-plugin');
    if (install) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, 'index.js'), deepseekSource, { mode: 0o600 });
      writeFileSync(join(dir, 'master.js'), masterSource, { mode: 0o600 });
      saveJson(join(dir, 'package.json'), { name: '@agent-relay/deepseek', version: '0.1.0', type: 'module', exports: './index.js',
        description: 'Agent Relay native question bridge', dsh: { bundle: { patch: './cordis.patch.yml' } } });
      // JSON is a YAML subset. The path is local configuration, never model context.
      writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'agent-relay', name: '@agent-relay/deepseek',
        config: { connectionPath: this.connectionPath } }] }]), { mode: 0o600 });
      const profile = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', 'desktop', 'package.json');
      if (existsSync(profile)) {
        const dependencies = JSON.parse(readFileSync(profile, 'utf8')).dependencies ?? {};
        const legacy = dependencies['@local/agent-notifier-deepseek'];
        if (typeof legacy === 'string' && legacy.startsWith('link:') && legacy.endsWith('/demo/agent-notifier/deepseek-plugin')) {
          await command([cli, 'plugin', '--profile', 'desktop', 'remove', '@local/agent-notifier-deepseek']);
        }
      }
      await command([cli, 'plugin', '--profile', 'desktop', 'add', `link:${dir}`]);
    } else await command([cli, 'plugin', '--profile', 'desktop', 'remove', '@agent-relay/deepseek']);
    this.state.notes.deepseek = install ? 'Open DeepSeek Harness to load Agent Relay. Both answer forms stay available.' : 'Plugin uninstalled.';
  }
}
