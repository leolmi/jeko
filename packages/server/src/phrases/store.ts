import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isPhrase, phraseKey, prunePhrases, sortPhrases, type Phrase } from '@jeko/shared';
import { readJson, writeJson } from '../data/files.js';

/** Messaggi frequenti in `phrases.json`: pochi, brevi, contati a ogni invio. */
export class PhraseStore {
  private readonly file: string;
  private items: Phrase[];

  constructor(dataDir: string) {
    this.file = join(dataDir, 'phrases.json');
    this.items = readJson<Phrase[]>(this.file, []);
  }

  /** Le voci, fissate prima, poi le più usate di recente. */
  list(now = new Date()): Phrase[] {
    return sortPhrases(this.items, now);
  }

  /** Messaggio inviato: se è breve e su una riga, conta un uso (le varianti sono la stessa voce). */
  use(text: string | null | undefined, now = new Date()): void {
    if (!text || !isPhrase(text)) return;
    this.save(
      prunePhrases(
        this.upsert(text, now, (p) => ({ ...p, uses: p.uses + 1 })),
        now,
      ),
    );
  }

  /** Voce fissata a mano (o una già esistente che si fissa). */
  pin(text: string, now = new Date()): Phrase | null {
    if (!isPhrase(text)) return null;
    const items = this.upsert(text, now, (p) => ({ ...p, pinned: true }));
    const key = phraseKey(text);
    this.save(items);
    return items.find((p) => phraseKey(p.text) === key) ?? null;
  }

  update(id: string, pinned: boolean): Phrase | null {
    const current = this.items.find((p) => p.id === id);
    if (!current) return null;
    const updated: Phrase = { ...current, pinned };
    if (!pinned) delete updated.pinned;
    this.save(this.items.map((p) => (p.id === id ? updated : p)));
    return updated;
  }

  remove(id: string): boolean {
    if (!this.items.some((p) => p.id === id)) return false;
    this.save(this.items.filter((p) => p.id !== id));
    return true;
  }

  /** Aggiorna la voce con la stessa chiave (testo e ora diventano gli ultimi) o ne aggiunge una. */
  private upsert(text: string, now: Date, change: (p: Phrase) => Phrase): Phrase[] {
    const t = text.trim();
    const key = phraseKey(t);
    const at = now.toISOString();
    const found = this.items.find((p) => phraseKey(p.text) === key);
    if (found)
      return this.items.map((p) => (p === found ? change({ ...p, text: t, lastUsed: at }) : p));
    return [...this.items, change({ id: randomUUID(), text: t, uses: 0, lastUsed: at })];
  }

  private save(items: Phrase[]): void {
    writeJson(this.file, items);
    this.items = items;
  }
}
