// Is any part of a slot the player may pick under something outside the map
// (the Exploring panel, the icon key, the zoom buttons)? Used by
// adventurer-olympics.spec.ts in a real game; ao-slots.spec.ts shows that it
// catches a slot that is only partly covered.

import type { Page } from '@playwright/test';

export interface SlotCheck {
  /** Slots with some part on view, so really looked at. */
  sampled: number;
  /** One line for each slot with a covered part. */
  covered: string[];
}

/**
 * Looks at every lit slot over its whole hex, a point each 2px, not only at
 * its centre. The parts of a slot scrolled out of the map's view, or outside
 * the window, are left out: the player scrolls to them. A slot with no part on
 * view is not counted in `sampled`.
 */
export async function checkSlots(page: Page): Promise<SlotCheck> {
  return page.evaluate(() => {
    const STEP = 2;
    const EDGE = 1; // a point this close to the hex's edge may round to its neighbour
    const covered: string[] = [];
    let sampled = 0;
    const map = document.querySelector('.zk-hexmap');
    if (!map) return { sampled, covered };
    const view = map.getBoundingClientRect();
    const left = Math.max(view.left, 0), right = Math.min(view.right, window.innerWidth);
    const top = Math.max(view.top, 0), bottom = Math.min(view.bottom, window.innerHeight);
    document.querySelectorAll('.zk-hex.ghost.zk-lit').forEach((slot, i) => {
      const r = slot.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const w = r.width / 2 - EDGE, h = r.height / 2 - EDGE;
      let points = 0, hidden = 0, first = '';
      for (let dy = -h; dy <= h; dy += STEP) {
        // Adventurer Olympics' hexes are flat-topped: full width across the
        // middle, half of it at the top and the bottom.
        const half = w * (1 - Math.abs(dy) / h / 2);
        for (let dx = -half; dx <= half; dx += STEP) {
          const x = cx + dx, y = cy + dy;
          if (x <= left || x >= right || y <= top || y >= bottom) continue;
          points++;
          const hit = document.elementFromPoint(x, y);
          if (hit && map.contains(hit)) continue;
          hidden++;
          first ||= `${Math.round(x)},${Math.round(y)} by ${hit ? hit.getAttribute('class') || hit.tagName : 'nothing'}`;
        }
      }
      if (points) sampled++;
      if (hidden) covered.push(`slot ${i} in ${window.innerWidth}x${window.innerHeight}: ${hidden} of ${points} points covered, first at ${first}`);
    });
    return { sampled, covered };
  });
}
