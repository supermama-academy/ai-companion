import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { command, saveJson } from './integrations';

export class RelayNetwork {
  private config: { enabled: boolean; port?: number } = { enabled: false };
  private file?: string;
  constructor(directory?: string) {
    if (directory) {
      this.file = join(directory, 'network.json');
      if (existsSync(this.file)) this.config = JSON.parse(readFileSync(this.file, 'utf8'));
    }
  }
  private save() { if (this.file) saveJson(this.file, this.config); }
  async restore(port: number) { if (this.config.enabled) await this.enable(port); }
  private cli() { return ['/Applications/Tailscale.app/Contents/MacOS/Tailscale'].find(existsSync) || Bun.which('tailscale') || ['/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'].find(existsSync); }
  async status() {
    const cli = this.cli();
    if (!cli) return { installed: false, connected: false, name: hostname(), error: 'Install Tailscale on this Mac to connect Relay.' };
    try {
      const status = JSON.parse(await command([cli, 'status', '--json'], 5000));
      const host = status.Self?.DNSName?.replace(/\.$/, '');
      const address = host ? `https://${host}:8443` : undefined;
      const serve = JSON.parse(await command([cli, 'serve', 'status', '--json'], 5000));
      return { installed: true, connected: status.BackendState === 'Running', name: status.Self?.HostName || hostname(),
        host, ip: status.Self?.TailscaleIPs?.find((ip: string) => ip.startsWith('100.')), address,
        serving: this.config.enabled && serve.Web?.[`${host}:8443`]?.Handlers?.['/']?.Proxy === `http://127.0.0.1:${this.config.port}`, loginUrl: status.AuthURL || undefined };
    } catch { return { installed: true, connected: false, name: hostname(), error: 'Open Tailscale on this Mac and sign in, then refresh.' }; }
  }
  async enable(port: number) {
    const cli = this.cli();
    if (!cli) throw Error('Install and sign in to Tailscale first.');
    const status = await this.status();
    if (!status.connected || !status.host) throw Error(status.error || 'Sign in to Tailscale first.');
    const config = JSON.parse(await command([cli, 'serve', 'status', '--json'], 5000));
    const existing = config.Web?.[`${status.host}:8443`];
    const proxy = `http://127.0.0.1:${port}`;
    if (config.AllowFunnel?.[`${status.host}:8443`]) throw Error('Port 8443 is configured for Funnel. Choose a private Serve port before enabling Relay.');
    if (existing && existing.Handlers?.['/']?.Proxy !== proxy &&
        existing.Handlers?.['/']?.Proxy !== `http://127.0.0.1:${this.config.port}`) throw Error('Tailscale port 8443 is already used by another service.');
    await command([cli, 'serve', '--bg', '--https=8443', proxy], 20000);
    this.config = { enabled: true, port }; this.save();
    return this.status();
  }
  async disable(port: number) {
    this.config.enabled = false; this.save();
    const cli = this.cli();
    if (!cli) return;
    const status = await this.status();
    const config = JSON.parse(await command([cli, 'serve', 'status', '--json'], 5000));
    if (config.Web?.[`${status.host}:8443`]?.Handlers?.['/']?.Proxy === `http://127.0.0.1:${this.config.port ?? port}`) {
      await command([cli, 'serve', '--https=8443', 'off']);
    }
  }
}
