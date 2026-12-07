import { placeFlyout } from './flyout';

const view = { width: 1200, height: 800 };

describe('placeFlyout', () => {
  it('apre a sinistra del menu, verso l’alto se la voce è in basso', () => {
    const menu = { left: 900, right: 1100, top: 600, bottom: 760 };
    const item = { left: 904, right: 1096, top: 640, bottom: 672 };
    expect(placeFlyout(item, menu, view)).toEqual({
      right: 1200 - 900 + 4,
      bottom: 800 - 672 - 5,
      maxHeight: 672 + 5 - 4,
    });
  });

  it('apre a destra se lì c’è più posto, verso il basso se la voce è in alto', () => {
    const menu = { left: 50, right: 250, top: 60, bottom: 200 };
    const item = { left: 54, right: 246, top: 100, bottom: 132 };
    expect(placeFlyout(item, menu, view)).toEqual({
      left: 254,
      top: 95,
      maxHeight: 800 - 100 + 5 - 4,
    });
  });

  it('su uno schermo stretto non c’è posto: null', () => {
    const menu = { left: 150, right: 350, top: 400, bottom: 560 };
    const item = { left: 154, right: 346, top: 500, bottom: 532 };
    expect(placeFlyout(item, menu, { width: 390, height: 800 })).toBeNull();
  });
});
