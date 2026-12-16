export type { Harness } from './catalog';
import type { Harness } from './catalog';
export type Question = { id: string; question: string; header?: string; isMultiSelect?: boolean; options?: { label: string; description?: string }[] };
export type Answer = { id: string; selected: string[]; custom?: string };
export type RelayEvent = {
  nativeCompletion?: { initialNumSteps: number; invocationNum: number };
  answerHistory?: import('./answer-history').AnswerReceipt[];
  nativeQuestion?: { callId: string; turnId: string | number };
  nativeAnswerResult?: { callId: string; createdAt: string; answers: Answer[] };
  context?: import('./context').QuestionContext;
  id: string; harness: Harness; sessionId: string; type: string; receivedAt: string;
  payload: Record<string, unknown>; questions?: Question[];
  answerStatus?: 'pending' | 'queued' | 'submitted' | 'resolved' | 'answered-in-app' | 'closed';
  outcome?: string; note?: string;
  kind?: 'question' | 'completed'; turnId?: string | number; message?: string;
  answerDelivery?: 'native' | 'controller' | 'computer-use';
};
export const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
export function questionsOf(value: unknown): Question[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 16) return;
  const ids = new Set();
  for (const q of value) {
    if (!object(q) || typeof q.id !== 'string' || !q.id || ids.has(q.id) ||
      typeof q.question !== 'string' || !q.question.trim() ||
      (q.header !== undefined && typeof q.header !== 'string') ||
      (q.isMultiSelect !== undefined && typeof q.isMultiSelect !== 'boolean') ||
      (q.options != null && (!Array.isArray(q.options) || q.options.length > 100 ||
        !q.options.every((o: unknown) => object(o) && typeof o.label === 'string' && o.label &&
          (o.description === undefined || typeof o.description === 'string'))))) return;
    ids.add(q.id);
  }
  return value;
}
export function answersOf(questions: Question[], value: unknown): Answer[] | undefined {
  if (!object(value) || Object.keys(value).length !== questions.length) return;
  const answers: Answer[] = [];
  for (const q of questions) {
    const a = value[q.id];
    if (!object(a) || !Array.isArray(a.selected) || new Set(a.selected).size !== a.selected.length ||
      a.selected.some((i: unknown) => !Number.isInteger(i) || Number(i) < 0 || Number(i) >= (q.options?.length ?? 0)) ||
      (a.custom !== undefined && (typeof a.custom !== 'string' || !a.custom.trim() || a.custom.length > 2000))) return;
    const custom = a.custom?.trim();
    const count = a.selected.length + Number(!!custom);
    if (!count || (!q.isMultiSelect && count !== 1)) return;
    answers.push({ id: q.id, selected: a.selected.map((i: number) => q.options![i]!.label), ...(custom && { custom }) });
  }
  return answers;
}
