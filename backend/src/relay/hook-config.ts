import { hookEvents, type HookHarness } from './catalog';
import { object } from './protocol';

/** Merge only our exact command; preserve unrelated hooks and configuration fields. */
export function hookConfiguration(config: unknown, harness: HookHarness, command: string, enable: boolean) {
  if (!object(config)) throw Error('Invalid hook configuration.');
  const next = structuredClone(config);
  if (harness === 'antigravity') {
    const owned = next['agent-relay'];
    if (owned !== undefined && (!object(owned) || Object.entries(owned).some(([event, handlers]) =>
      event !== 'enabled' && (!Array.isArray(handlers) || !handlers.every(group => object(group) &&
        (Array.isArray(group.hooks) ? group.hooks.every((h: any) => h.command === command) : group.command === command)))))) {
      throw Error('Another Antigravity customization already uses the name agent-relay.');
    }
    delete next['agent-relay'];
    if (enable) {
      const hooks: Record<string, unknown> = { enabled: true };
      for (const event of hookEvents.antigravity) {
        const handler = { type: 'command', command, timeout: 2 };
        hooks[event] = ['PreToolUse', 'PostToolUse'].includes(event) ? [{ matcher: '*', hooks: [handler] }] : [handler];
      }
      next['agent-relay'] = hooks;
    }
    return next;
  }
  if (next.hooks !== undefined && !object(next.hooks)) throw Error('Invalid hooks object.');
  const hooks = next.hooks ?? {};
  for (const event of hookEvents[harness]) {
    const groups = hooks[event] ?? [];
    if (!Array.isArray(groups) || !groups.every(g => object(g) && Array.isArray(g.hooks))) throw Error(`Invalid ${harness} ${event} hooks.`);
    const kept = groups.flatMap(g => {
      const handlers = g.hooks.filter((h: any) => h.command !== command);
      return handlers.length || !g.hooks.length ? [{ ...g, hooks: handlers }] : [];
    });
    if (enable) kept.push({ ...(event === 'PreToolUse' && harness === 'codex' && { matcher: '^(request_user_input|request_user_input_async)$' }),
      hooks: [{ type: 'command', command, statusMessage: 'Forwarding to Agent Relay', timeout: 2 }] });
    if (kept.length) hooks[event] = kept; else delete hooks[event];
  }
  if (Object.keys(hooks).length || next.hooks !== undefined) next.hooks = hooks;
  return next;
}
