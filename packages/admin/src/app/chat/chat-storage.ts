import { signal } from '@angular/core';
import type { AgentChoice } from '@jeko/shared';
import { storage } from '../core/storage';

/** Primo task della chat essenziale in corso. */
export const CHAT_ROOT_KEY = 'chat';

const root = signal<string | null>(storage.get(CHAT_ROOT_KEY) || null);
/** Primo task della chat in corso, condiviso tra la chat e la barra laterale; null = nessuna. */
export const chatRoot = root.asReadonly();

/** Cambia la chat in corso e la ricorda. */
export function setChatRoot(id: string | null): void {
  root.set(id);
  storage.set(CHAT_ROOT_KEY, id ?? '');
}
/** Testo scritto nella chat essenziale e non ancora inviato. */
export const CHAT_DRAFT_KEY = 'chat.draft';

/** Testo da inviare: resta cambiando pagina e ricaricando (salvato in `storeChatDraft`). */
export const chatDraft = signal(storage.get(CHAT_DRAFT_KEY) ?? '');

/** Ricorda il testo da inviare. */
export function storeChatDraft(text: string): void {
  storage.set(CHAT_DRAFT_KEY, text);
}

/** Chat a tutta larghezza (solo i messaggi; il riquadro del prompt resta al centro). */
export const CHAT_WIDE_KEY = 'chat.wide';

const wide = signal(storage.get(CHAT_WIDE_KEY) === '1');
export const chatWide = wide.asReadonly();

/** Allarga o restringe la chat e lo ricorda. */
export function toggleChatWide(): void {
  wide.update((v) => !v);
  storage.set(CHAT_WIDE_KEY, wide() ? '1' : '');
}

/** Modello e ragionamento scelti per la chat essenziale. */
export const CHAT_AGENT_KEY = 'chat.agent';

/** Modello e ragionamento salvati per la chat; `{}` se assenti o illeggibili. */
export function savedAgent(): AgentChoice {
  try {
    const v: unknown = JSON.parse(storage.get(CHAT_AGENT_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as AgentChoice) : {};
  } catch {
    return {};
  }
}
