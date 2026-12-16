import { answersOf, object, type Answer, type Question, type RelayEvent } from './protocol';
export type AnswerReceipt = {
  id: string; source: 'relay' | 'native'; createdAt: string; answers: Answer[];
  status: 'queued' | 'submitted' | 'resolved' | 'failed' | 'superseded' | 'closed' | 'uncertain';
};
export function nativeAnswersOf(questions: Question[], input: unknown): Answer[] | undefined {
  if (!Array.isArray(input) || input.length !== questions.length || new Set(input.map(a => a?.id)).size !== questions.length) return;
  const byId = new Map(input.map(a => [a?.id, a]));
  const values: Record<string, unknown> = {};
  for (const q of questions) {
    const a = byId.get(q.id);
    if (!object(a) || !Array.isArray(a.selected) || a.selected.some((label: unknown) => typeof label !== 'string')) return;
    values[q.id] = { selected: a.selected.map((label: string) => q.options?.findIndex(o => o.label === label) ?? -1), ...(a.custom !== undefined && { custom: a.custom }) };
  }
  return answersOf(questions, values);
}
export function recordAnswer(event: RelayEvent, answers: Answer[], source: AnswerReceipt['source'], status: AnswerReceipt['status'], id: string = crypto.randomUUID(), createdAt = new Date().toISOString()) {
  const existing = event.answerHistory?.find(r => r.id === id);
  if (existing) return existing;
  const receipt: AnswerReceipt = { id, source, status, createdAt, answers: structuredClone(answers) };
  event.answerHistory = [...(event.answerHistory || []), receipt].slice(-32);
  return receipt;
}
export function receiptStatus(event: RelayEvent, status: AnswerReceipt['status'], id?: string) {
  const receipt = id ? event.answerHistory?.find(r => r.id === id) : event.answerHistory?.findLast(r => r.source === 'relay');
  if (receipt) receipt.status = status;
}
export function settleAnswers(event: RelayEvent) {
  if (event.outcome === 'canceled') { receiptStatus(event, 'closed'); return; }
  if (event.outcome === 'dashboard') { receiptStatus(event, 'resolved'); return; }
  if (event.outcome === 'desktop') {
    for (const receipt of event.answerHistory || []) if (receipt.source === 'relay' && !['failed','closed'].includes(receipt.status)) receipt.status = 'superseded';
    const result = event.nativeAnswerResult;
    if (result) recordAnswer(event, result.answers, 'native', 'resolved', `native:${result.callId}`, result.createdAt);
  }
}
