import { object } from './protocol';

export type ContextMessage = {
  id: string; role: 'user' | 'assistant'; text: string; source: string;
  timestamp?: string; turnId?: string | number; seq?: number; truncated: boolean;
};
export type QuestionContext = {
  source: 'codex.transcript' | 'deepseek.session-events'; sessionId: string;
  turnId?: string | number; toolCallId?: string; throughSeq?: number;
  capturedAt: string; title?: string; workspace?: string; branch?: string;
  messages: ContextMessage[]; windowTruncated: boolean; messagesTruncated: boolean;
  boundaryPending?: boolean;
};
export function timestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return;
  const date = new Date(typeof value === 'number' ? (value > 100_000_000_000 ? value : value * 1000) : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}
export function excerpt(message: Omit<ContextMessage, 'truncated'>): ContextMessage {
  return { ...message, text: message.text.slice(0, 2000), truncated: message.text.length > 2000 };
}
/** Strict reduced contract: ingress cannot smuggle unbounded transcript data into snapshots. */
export function codexContextOf(value: unknown): QuestionContext | undefined {
  if (!object(value) || value.source !== 'codex.transcript' || typeof value.sessionId !== 'string' ||
    typeof value.turnId !== 'string' || typeof value.toolCallId !== 'string' || !timestamp(value.capturedAt) ||
    !Array.isArray(value.messages) || value.messages.length > 4 ||
    typeof value.windowTruncated !== 'boolean' || typeof value.messagesTruncated !== 'boolean') return;
  for (const key of ['workspace', 'branch']) if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > 4096)) return;
  const messages: ContextMessage[] = [];
  for (const item of value.messages) {
    if (!object(item) || typeof item.id !== 'string' || item.id.length > 512 ||
      !['user', 'assistant'].includes(item.role) || typeof item.text !== 'string' || !item.text || item.text.length > 2000 ||
      item.source !== (item.role === 'user' ? 'user' : 'model') || typeof item.truncated !== 'boolean' ||
      (item.turnId !== undefined && typeof item.turnId !== 'string') ||
      (item.timestamp !== undefined && !timestamp(item.timestamp))) return;
    messages.push({ id: item.id, role: item.role, text: item.text, source: item.source, truncated: item.truncated,
      ...(item.turnId !== undefined && { turnId: item.turnId }), ...(item.timestamp && { timestamp: item.timestamp }) });
  }
  if (new Set(messages.map(m => m.id)).size !== messages.length) return;
  return { source: value.source, sessionId: value.sessionId, turnId: value.turnId, toolCallId: value.toolCallId,
    capturedAt: value.capturedAt, messages, windowTruncated: value.windowTruncated, messagesTruncated: value.messagesTruncated,
    ...(value.workspace && { workspace: value.workspace }), ...(value.branch && { branch: value.branch }) };
}
