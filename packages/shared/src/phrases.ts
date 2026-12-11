import { Type, type Static } from '@sinclair/typebox';
import { Id, Timestamp } from './contract.js';

/**
 * Messaggi frequenti: quelli brevi inviati più volte, da suggerire in grigio nella chat mentre
 * si scrive (Tab li completa). Pochi e piccoli: oltre il limite esce chi vale meno.
 */
export const PHRASE_MAX_LENGTH = 150;
/** Voci tenute al massimo. */
export const PHRASE_LIMIT = 50;
/** Usi perché una voce non fissata venga suggerita. */
export const PHRASE_MIN_USES = 2;
/** Giorni dopo cui una voce usata una volta sola (e non fissata) se ne va. */
export const PHRASE_TTL_DAYS = 30;
/** Giorni in cui il peso di un uso si dimezza. */
const HALF_LIFE_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

const PhraseText = Type.String({ minLength: 1, maxLength: PHRASE_MAX_LENGTH, pattern: '\\S' });

export const PhraseSchema = Type.Object({
  id: Id,
  /** Ultima forma usata. */
  text: PhraseText,
  uses: Type.Integer({ minimum: 0 }),
  lastUsed: Timestamp,
  /** Fissata a mano: suggerita sempre, non scade. */
  pinned: Type.Optional(Type.Boolean()),
});
export type Phrase = Static<typeof PhraseSchema>;

export const CreatePhraseSchema = Type.Object(
  { text: PhraseText },
  { additionalProperties: false },
);
export type CreatePhrase = Static<typeof CreatePhraseSchema>;

export const UpdatePhraseSchema = Type.Object(
  { pinned: Type.Boolean() },
  { additionalProperties: false },
);
export type UpdatePhrase = Static<typeof UpdatePhraseSchema>;

/**
 * Chiave che rende uguali le varianti dello stesso messaggio: minuscole, spazi compattati,
 * punteggiatura finale tolta. "Fai i test." e "fai  i test" sono la stessa voce.
 */
export function phraseKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.,;:!?…]+$/u, '');
}

/** Il messaggio può diventare una voce: una riga sola, breve, non vuoto. */
export function isPhrase(text: string): boolean {
  const t = text.trim();
  return !!phraseKey(t) && t.length <= PHRASE_MAX_LENGTH && !/[\r\n]/.test(t);
}

/** Valore della voce: usi pesati per quanto sono recenti. */
export function phraseScore(p: Phrase, now: Date): number {
  const days = Math.max(0, now.getTime() - Date.parse(p.lastUsed)) / DAY;
  return p.uses * 0.5 ** (days / HALF_LIFE_DAYS);
}

/** Voci in ordine: fissate prima, poi per valore. */
export function sortPhrases(list: Phrase[], now: Date): Phrase[] {
  return [...list].sort(
    (a, b) => Number(!!b.pinned) - Number(!!a.pinned) || phraseScore(b, now) - phraseScore(a, now),
  );
}

/**
 * Toglie le voci usate una volta sola da più di `PHRASE_TTL_DAYS` giorni e, oltre
 * `PHRASE_LIMIT`, quelle che valgono meno. Le fissate restano.
 */
export function prunePhrases(list: Phrase[], now: Date): Phrase[] {
  const expired = now.getTime() - PHRASE_TTL_DAYS * DAY;
  const alive = list.filter(
    (p) => p.pinned || p.uses >= PHRASE_MIN_USES || Date.parse(p.lastUsed) >= expired,
  );
  return sortPhrases(alive, now).slice(
    0,
    Math.max(PHRASE_LIMIT, alive.filter((p) => p.pinned).length),
  );
}

/**
 * Completamento del testo scritto: la parte che manca della voce migliore che comincia così
 * (maiuscole a parte). Solo su una riga, con almeno 2 caratteri, tra le voci fissate o usate
 * almeno `PHRASE_MIN_USES` volte; null se non ce n'è.
 */
export function suggestPhrase(draft: string, list: Phrase[], now: Date): string | null {
  if (draft.trim().length < 2 || /[\r\n]/.test(draft)) return null;
  const start = draft.toLowerCase();
  const best = sortPhrases(
    list.filter(
      (p) =>
        (p.pinned || p.uses >= PHRASE_MIN_USES) &&
        p.text.length > draft.length &&
        p.text.toLowerCase().startsWith(start),
    ),
    now,
  )[0];
  return best ? best.text.slice(draft.length) : null;
}
