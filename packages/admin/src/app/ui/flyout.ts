/** Posizione di un sottomenu, in coordinate della finestra (`position: fixed`). */
export interface FlyoutPlace {
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Larghezza che serve al sottomenu accanto al menu. */
export const FLYOUT_WIDTH = 224;
/** Distanza dal menu e dai bordi della finestra. */
const GAP = 4;
/** Il bordo e il padding del sottomenu: così la prima voce sta all'altezza di quella che lo apre. */
const PAD = 5;

/**
 * Dove aprire il sottomenu della voce `item` del menu `menu`: dal lato del menu con più posto
 * (a sinistra se il menu si apre a sinistra del pulsante), allineato alla voce, verso l'alto se
 * la voce è nella metà bassa della finestra. Null se non c'è posto: allora va al posto del menu.
 */
export function placeFlyout(
  item: Box,
  menu: Box,
  view: { width: number; height: number },
  width = FLYOUT_WIDTH,
): FlyoutPlace | null {
  const leftRoom = menu.left - GAP;
  const rightRoom = view.width - menu.right - GAP;
  if (Math.max(leftRoom, rightRoom) < width + GAP) return null;
  const side =
    leftRoom >= rightRoom ? { right: view.width - menu.left + GAP } : { left: menu.right + GAP };
  const up = item.top > view.height / 2;
  return up
    ? { ...side, bottom: view.height - item.bottom - PAD, maxHeight: item.bottom + PAD - GAP }
    : { ...side, top: item.top - PAD, maxHeight: view.height - item.top + PAD - GAP };
}
