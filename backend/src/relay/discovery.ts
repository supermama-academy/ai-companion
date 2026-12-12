import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type AppInstallation = { path: string; name: string; bundleId: string; version?: string };
const cache = new Map<string, { at: number; apps: AppInstallation[] }>();
/** Bundle identity handles renamed apps, including Codex installed as ChatGPT.app. */
export function discoverApplications(roots: string[]): AppInstallation[] {
  const key = JSON.stringify(roots);
  const previous = cache.get(key);
  if (previous && Date.now() - previous.at < 10000) return previous.apps;
  const apps: AppInstallation[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.name.endsWith('.app') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      const path = join(root, entry.name);
      try {
        const file = join(path, 'Contents', 'Info.plist');
        const buffer = readFileSync(file);
        let info: Record<string, string>;
        if (buffer.subarray(0, 6).toString() === 'bplist') {
          const result = Bun.spawnSync(['/usr/bin/plutil', '-convert', 'json', '-o', '-', file], { stdout: 'pipe', stderr: 'ignore' });
          if (result.exitCode !== 0) continue;
          info = JSON.parse(result.stdout.toString());
        } else {
          const xml = buffer.toString(); info = {};
          for (const field of ['CFBundleIdentifier', 'CFBundleShortVersionString', 'CFBundleDisplayName', 'CFBundleName']) {
            const match = new RegExp(`<key>\\s*${field}\\s*</key>\\s*<string>([^<]*)</string>`).exec(xml);
            if (match) info[field] = match[1]!;
          }
        }
        if (info.CFBundleIdentifier) apps.push({ path, name: info.CFBundleDisplayName || info.CFBundleName || entry.name,
          bundleId: info.CFBundleIdentifier, version: info.CFBundleShortVersionString });
      } catch { /* An unrelated unreadable app is not an installation signal. */ }
    }
  }
  cache.set(key, { at: Date.now(), apps }); return apps;
}
