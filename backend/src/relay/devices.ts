import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveJson } from './integrations';
import { object } from './protocol';

type Device = { id: string; name: string; platform: string; owner: string; pairedAt: string; lastSeen: string; appId?: string };
export const deviceIdValid = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);

/** Tailnet identity authorizes access. The installation ID is metadata, never a credential. */
export class RelayDevices {
  private file: string;
  private devices: Device[] = [];
  private connections = new Map<string, number>();
  constructor(root: string, private changed: () => void) {
    this.file = join(root, 'devices.json');
    if (existsSync(this.file)) this.devices = JSON.parse(readFileSync(this.file, 'utf8'));
  }
  list() { return this.devices.map(d => ({ ...d, online: (this.connections.get(d.id) ?? 0) > 0 })); }
  register(input: unknown, owner: string) {
    if (!object(input) || !deviceIdValid(input.id) || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80 ||
      !['ios', 'android', 'web'].includes(input.platform)) return 400;
    const existing = this.devices.find(d => d.id === input.id);
    if (existing && existing.owner !== owner) return 403;
    if (!existing && this.devices.length >= 100) return 409;
    const now = new Date().toISOString();
    const appId = typeof input.appId === 'string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(input.appId) ? input.appId : undefined;
    if (existing) Object.assign(existing, { name: input.name.trim(), platform: input.platform, lastSeen: now, ...(appId && { appId }) });
    else this.devices.push({ id: input.id, name: input.name.trim(), platform: input.platform, owner, pairedAt: now, lastSeen: now, ...(appId && { appId }) });
    this.save(); return 200;
  }
  owns(id: string, owner: string) { return this.devices.some(d => d.id === id && d.owner === owner); }
  connected(id: string) { this.connections.set(id, (this.connections.get(id) ?? 0) + 1); this.touch(id); }
  acknowledged(id: string) { this.touch(id); }
  disconnected(id: string) {
    this.connections.set(id, Math.max(0, (this.connections.get(id) ?? 1) - 1)); this.touch(id);
  }
  private touch(id: string) { const device = this.devices.find(d => d.id === id); if (device) device.lastSeen = new Date().toISOString(); this.save(); }
  private save() { saveJson(this.file, this.devices); this.changed(); }
}
