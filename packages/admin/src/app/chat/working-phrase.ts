/** Le frasi di attesa della chat: un'unica traduzione con le frasi separate da `|`. */
export function workingPhrases(text: string): string[] {
  const list = text
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : [text];
}

/** Indice a caso di una frase fra `count`, diverso da `previous` se ce n'è più d'una. */
export function nextPhrase(count: number, previous: number, random = Math.random): number {
  if (count <= 1) return 0;
  if (previous < 0 || previous >= count) return Math.floor(random() * count);
  const i = Math.floor(random() * (count - 1));
  return i >= previous ? i + 1 : i;
}
