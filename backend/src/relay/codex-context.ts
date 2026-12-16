import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { object } from './protocol';
import { excerpt, timestamp, type ContextMessage, type QuestionContext } from './context';

export const HEADER_BYTES = 64 * 1024;
export const TAIL_BYTES = 1024 * 1024;
function records(buffer: Buffer, skipFirst = false) {
  const text = buffer.toString('utf8');
  const lines = text.slice(skipFirst ? text.indexOf('\n') + 1 : 0, text.lastIndexOf('\n') + 1).split('\n');
  return lines.flatMap(line => { try { const value = JSON.parse(line); return object(value) ? [value] : []; } catch { return []; } });
}
/** This parser accepts only the observed native response_item format with item provenance. */
export function parseCodexContext(header: Buffer, tail: Buffer, hook: any, tailOffset = 0): QuestionContext | undefined {
  const metadata = records(header).find(r => r.type === 'session_meta')?.payload;
  if (!object(metadata) || metadata.id !== hook.session_id || metadata.session_id !== hook.session_id ||
    typeof hook.turn_id !== 'string' || typeof hook.tool_use_id !== 'string') return;
  const items = records(tail, tailOffset > 0);
  const question = items.findIndex(r => r.type === 'response_item' && r.payload?.type === 'function_call' &&
    r.payload.call_id === hook.tool_use_id && r.payload.name === hook.tool_name &&
    r.payload.internal_chat_message_metadata_passthrough?.turn_id === hook.turn_id);
  if (question < 0) return;
  const messages: ContextMessage[] = [];
  const seen = new Set<string>();
  for (const record of items.slice(0, question)) {
    const p = record.payload, meta = p?.internal_chat_message_metadata_passthrough;
    if (record.type !== 'response_item' || p?.type !== 'message' || !['user', 'assistant'].includes(p.role) ||
      (p.role === 'assistant' && p.phase !== undefined && !['commentary', 'final_answer'].includes(p.phase)) ||
      typeof p.id !== 'string' || seen.has(p.id) || !Array.isArray(p.content) || !object(meta)) continue;
    seen.add(p.id);
    const blocks = p.content.filter((block: any, index: number) => {
      if (!object(block) || typeof block.text !== 'string') return false;
      if (p.role === 'assistant') return block.type === 'output_text';
      return block.type === 'input_text' && meta.content_item_kinds?.[index] === 'user.text' &&
        meta.content_item_metadata?.[index]?.provenance?.type === 'user';
    });
    const text = blocks.map((b: any) => b.text).join('\n');
    if (!text) continue;
    const time = timestamp(meta.create_time ?? record.timestamp);
    messages.push(excerpt({ id: p.id, role: p.role, text, source: p.role === 'user' ? 'user' : 'model',
      ...(typeof meta.turn_id === 'string' && { turnId: meta.turn_id }), ...(time && { timestamp: time }) }));
  }
  return { source: 'codex.transcript', sessionId: hook.session_id, turnId: hook.turn_id, toolCallId: hook.tool_use_id,
    capturedAt: new Date().toISOString(), ...(typeof metadata.cwd === 'string' && { workspace: metadata.cwd }),
    ...(typeof metadata.git?.branch === 'string' && { branch: metadata.git.branch }),
    messages: messages.slice(-4), windowTruncated: tailOffset > 0, messagesTruncated: messages.length > 4 };
}
async function read(hook: any, signal: AbortSignal): Promise<QuestionContext | undefined> {
  if (typeof hook.transcript_path !== 'string' || !isAbsolute(hook.transcript_path) || !hook.transcript_path.endsWith('.jsonl') || signal.aborted) return;
  let file;
  try {
    file = await open(hook.transcript_path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || signal.aborted) return;
    const header = Buffer.alloc(Math.min(stat.size, HEADER_BYTES));
    const tailOffset = Math.max(0, stat.size - TAIL_BYTES);
    const tail = Buffer.alloc(Math.min(stat.size, TAIL_BYTES));
    const [h, t] = await Promise.all([file.read(header, 0, header.length, 0), file.read(tail, 0, tail.length, tailOffset)]);
    if (signal.aborted) return;
    return parseCodexContext(header.subarray(0, h.bytesRead), tail.subarray(0, t.bytesRead), hook, tailOffset);
  } catch { return; } finally { await file?.close().catch(() => {}); }
}

/** Return on the shared hook deadline even if the filesystem is slow. The reader still closes its descriptor. */
export async function readCodexContext(hook: any, signal: AbortSignal): Promise<QuestionContext | undefined> {
  if (signal.aborted) return;
  let abort: () => void = () => {};
  const canceled = new Promise<undefined>(resolve => { abort = () => resolve(undefined); signal.addEventListener('abort', abort, { once: true }); });
  try { return await Promise.race([read(hook, signal), canceled]); }
  finally { signal.removeEventListener('abort', abort); }
}
