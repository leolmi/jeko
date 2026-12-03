import type { Attachment } from './contract.js';
import type { Answer } from './protocol.js';

/**
 * Testo che riceve l'agente: la richiesta (o il messaggio) seguita dai percorsi degli allegati,
 * da leggere con i suoi strumenti. Senza allegati resta com'è.
 */
export function withAttachments(text: string, attachments: readonly Attachment[] = []): string {
  if (!attachments.length) return text;
  const lines = attachments.map((a) => `- ${a.path}`);
  const head = 'Allegati (leggili dai loro percorsi):';
  return `${text.trimEnd()}\n\n${head}\n${lines.join('\n')}`;
}

/** Risposta come la riceve l'agente: un messaggio con allegati diventa testo con i percorsi. */
export function agentAnswer(answer: Answer): Answer {
  if (answer.kind !== 'ask' || !answer.attachments?.length) return answer;
  const { attachments, ...rest } = answer;
  return { ...rest, value: withAttachments(answer.value ?? '', attachments) };
}
