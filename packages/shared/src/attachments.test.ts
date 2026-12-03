import { describe, expect, it } from 'vitest';
import { agentAnswer, withAttachments } from './attachments.js';
import type { Attachment } from './contract.js';

const att = (path: string, kind: Attachment['kind'] = 'copy'): Attachment => ({
  id: '00000000-0000-4000-8000-000000000001',
  kind,
  name: path.split('/').pop()!,
  path,
});

describe('withAttachments', () => {
  it('aggiunge i percorsi in fondo', () => {
    expect(withAttachments('Guarda qui\n', [att('C:/a/foto.png'), att('C:/doc.pdf', 'link')])).toBe(
      'Guarda qui\n\nAllegati (leggili dai loro percorsi):\n- C:/a/foto.png\n- C:/doc.pdf',
    );
  });

  it('senza allegati lascia il testo', () => {
    expect(withAttachments('Ciao ')).toBe('Ciao ');
  });
});

describe('agentAnswer', () => {
  it('mette gli allegati nel messaggio', () => {
    expect(agentAnswer({ kind: 'ask', value: 'Ecco', attachments: [att('C:/x.txt')] })).toEqual({
      kind: 'ask',
      value: 'Ecco\n\nAllegati (leggili dai loro percorsi):\n- C:/x.txt',
    });
  });

  it('lascia com’è il resto', () => {
    const a = { kind: 'ask' as const, value: null };
    expect(agentAnswer(a)).toBe(a);
  });
});
