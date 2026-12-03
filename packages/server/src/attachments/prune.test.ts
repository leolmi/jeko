import { mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ABANDONED_MS, AttachmentStore } from './store.js';

describe('pulizia degli allegati', () => {
  it('toglie solo le copie abbandonate da più di 30 giorni', () => {
    const store = new AttachmentStore(mkdtempSync(join(tmpdir(), 'jeko-prune-')));
    const old = store.add('vecchio.txt', Buffer.from('a'));
    const fresh = store.add('nuovo.txt', Buffer.from('b'));
    const past = (Date.now() - ABANDONED_MS - 60_000) / 1000;
    utimesSync(join(old.path, '..'), past, past);

    expect(store.prune()).toBe(1);
    expect(store.get(old.id)).toBeNull();
    expect(store.get(fresh.id)).not.toBeNull();
    expect(store.prune()).toBe(0);
  });
});
