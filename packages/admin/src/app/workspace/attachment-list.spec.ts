import { attachmentName, formatSize, pastedPaths, previewKind } from './attachment-list';

describe('attachmentName', () => {
  const at = new Date(2026, 11, 3, 9, 5, 7);

  it('dà un nome alle immagini incollate', () => {
    expect(attachmentName({ name: 'image.png', type: 'image/png' }, at)).toBe(
      'incollato-20261203-090507.png',
    );
    expect(attachmentName({ name: '', type: 'image/jpeg' }, at)).toBe(
      'incollato-20261203-090507.jpg',
    );
    expect(attachmentName({ name: '', type: 'application/x-strano' }, at)).toBe(
      'incollato-20261203-090507.bin',
    );
  });

  it('lascia il nome dei file veri', () => {
    expect(attachmentName({ name: 'schema.png', type: 'image/png' }, at)).toBe('schema.png');
  });
});

describe('previewKind', () => {
  it('sceglie come mostrare una copia', () => {
    expect(previewKind({ kind: 'copy', mime: 'image/png' })).toBe('image');
    expect(previewKind({ kind: 'copy', mime: 'application/pdf' })).toBe('frame');
    expect(previewKind({ kind: 'copy', mime: 'text/markdown' })).toBe('frame');
    expect(previewKind({ kind: 'copy', mime: 'application/zip' })).toBe('none');
    expect(previewKind({ kind: 'copy' })).toBe('none');
  });

  it('dei collegamenti mostra solo i dati', () => {
    expect(previewKind({ kind: 'link', mime: 'image/png' })).toBe('none');
  });
});

describe('formatSize', () => {
  it('usa B, KB e MB', () => {
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(1536)).toBe('1,5 KB');
    expect(formatSize(3 * 1024 * 1024)).toBe('3 MB');
  });
});

describe('pastedPaths', () => {
  it('riconosce i percorsi, anche fra virgolette', () => {
    expect(
      pastedPaths(String.raw`"C:\Users\leo\foto.png"` + '\r\n' + String.raw`"D:\doc.pdf"`),
    ).toEqual([String.raw`C:\Users\leo\foto.png`, String.raw`D:\doc.pdf`]);
    expect(pastedPaths(String.raw`\\nas\condivisa\x.txt`)).toEqual([
      String.raw`\\nas\condivisa\x.txt`,
    ]);
    expect(pastedPaths('/home/leo/note.md\n')).toEqual(['/home/leo/note.md']);
  });

  it('lascia il testo qualsiasi', () => {
    expect(pastedPaths(String.raw`guarda C:\x.txt`)).toBeNull();
    expect(pastedPaths(String.raw`C:\x.txt` + '\naltro testo')).toBeNull();
    expect(pastedPaths('')).toBeNull();
    expect(pastedPaths('/ ')).toBeNull();
  });
});
