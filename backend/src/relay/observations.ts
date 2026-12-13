import { hookEvents, type HookHarness } from './catalog';
import { object, questionsOf } from './protocol';

/** Native request IDs and raw input are retained; observer-only hooks never create an answer waiter. */
export function hookObservation(harness: HookHarness, input: unknown) {
  if (!object(input)) return;
  const sessionId = harness === 'antigravity' ? input.conversationId : input.session_id;
  const type = harness === 'antigravity' ? input.hookEventName : input.hook_event_name;
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 512 ||
    typeof type !== 'string' || !(hookEvents[harness] as readonly string[]).includes(type)) return;
  const tool = harness === 'antigravity' ? input.toolCall?.name : input.tool_name;
  const args = harness === 'antigravity' ? input.toolCall?.args : input.tool_input;
  let questions;
  if (type === 'PreToolUse' && ['AskUserQuestion', 'ask_user_question', 'ask_question', 'request_user_input', 'request_user_input_async'].includes(tool) &&
      object(args) && Array.isArray(args.questions)) {
    questions = questionsOf(args.questions.map((q: any, index: number) => {
      if (!object(q)) return q;
      return { id: typeof q.id === 'string' && q.id ? q.id : String(index),
        question: q.question ?? (harness === 'codex' ? q.question_title ?? q.title : undefined),
        ...(typeof q.header === 'string' && { header: q.header }),
        isMultiSelect: q.multiSelect === true || q.is_multi_select === true || q.isMultiSelect === true,
        options: Array.isArray(q.options) ? q.options.map((o: any) => typeof o === 'string' ? { label: o } :
          object(o) ? { label: o.label ?? o.text, ...(typeof o.description === 'string' && { description: o.description }) } : o) : q.options };
    }));
  }
  return { harness, sessionId, type, payload: input, ...(questions && { questions }) };
}
