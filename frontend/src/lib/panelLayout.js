// Movable panels: the pieces shared by the layout tree (lib/dockTree.js) and
// the floating cards (components/Movable.jsx): which panels can move, keeping
// a card inside the window, snapping a card to its neighbours, and reordering
// the sidebar's sections. The layout itself is lib/dockTree.js.
import { SECTION_IDS } from "@/lib/sections";

export const PANEL_KINDS = ["inspector", "toolbar", "readout"];
export const isSectionKind = (k) => SECTION_IDS.includes(k);
/** Throwaway panels for stress-testing the docks (DockTestPanels). */
export const isTestKind = (k) => /^test-([1-9]|1[0-9]|20)$/.test(k);
// A floating card is never smaller than this.
export const MIN_CARD = { w: 96, h: 36 };

/** A floating card's top-left kept fully inside a window of `win` {w, h}. */
export function clampFloat(x, y, size, win, top = 0) {
  const maxX = Math.max(0, win.w - size.w);
  const maxY = Math.max(top, win.h - size.h);
  return { x: Math.min(maxX, Math.max(0, x)), y: Math.min(maxY, Math.max(top, y)) };
}

// The value in `lines` nearest to one of `edges` within `th`: { value, edge,
// line } (value = how far to shift so that edge sits on the line), or null.
function nearest(edges, lines, th) {
  let best = null;
  for (const [i, e] of edges.entries()) {
    for (const l of lines) {
      const d = Math.abs(l - e);
      if (d <= th && (!best || d < best.d)) best = { d, shift: l - e, edge: i, line: l };
    }
  }
  return best;
}

/** Snapping a card `r` {x, y, w, h} being moved: its edges and centre catch on
 *  the lines of `targets` (rects {left, top, right, bottom}: the window, the
 *  viewer, the other cards) within `th` px, so cards line up with each other
 *  and stack edge to edge. Returns { x, y, guides: { x?, y? } } (the lines it
 *  caught, to draw). */
export function snapMove(r, targets, th = 8) {
  const xs = []; const ys = [];
  for (const t of targets) { xs.push(t.left, t.right); ys.push(t.top, t.bottom); }
  const sx = nearest([r.x, r.x + r.w], xs, th);
  const sy = nearest([r.y, r.y + r.h], ys, th);
  return {
    x: r.x + (sx ? sx.shift : 0),
    y: r.y + (sy ? sy.shift : 0),
    guides: { ...(sx ? { x: sx.line } : {}), ...(sy ? { y: sy.line } : {}) },
  };
}

/** Snapping a card being resized from `edges` ("n", "s", "e", "w" in any
 *  combination): only the moving edges catch. `r` is the card as dragged;
 *  returns the snapped { x, y, w, h, guides }, never under MIN_CARD. */
export function snapResize(r, edges, targets, th = 8) {
  const xs = []; const ys = [];
  for (const t of targets) { xs.push(t.left, t.right); ys.push(t.top, t.bottom); }
  let { x, y, w, h } = r;
  const guides = {};
  if (edges.includes("e")) { const s = nearest([x + w], xs, th); if (s) { w += s.shift; guides.x = s.line; } }
  if (edges.includes("w")) { const s = nearest([x], xs, th); if (s) { x += s.shift; w -= s.shift; guides.x = s.line; } }
  if (edges.includes("s")) { const s = nearest([y + h], ys, th); if (s) { h += s.shift; guides.y = s.line; } }
  if (edges.includes("n")) { const s = nearest([y], ys, th); if (s) { y += s.shift; h -= s.shift; guides.y = s.line; } }
  if (w < MIN_CARD.w) { if (edges.includes("w")) x -= MIN_CARD.w - w; w = MIN_CARD.w; }
  if (h < MIN_CARD.h) { if (edges.includes("n")) y -= MIN_CARD.h - h; h = MIN_CARD.h; }
  return { x, y, w, h, guides };
}

/** Where a section dragged over the sidebar would land. `items` are the other
 *  visible sections { id, top, bottom } (any order); `y` the pointer. Returns
 *  { beforeId, lineY }: the section it goes in front of (null = at the end) and
 *  where to draw the insertion line. */
export function sectionDropTarget(items, y) {
  const rows = [...items].sort((a, b) => a.top - b.top);
  if (!rows.length) return { beforeId: null, lineY: y };
  for (const r of rows) {
    if (y < (r.top + r.bottom) / 2) return { beforeId: r.id, lineY: r.top };
  }
  return { beforeId: null, lineY: rows[rows.length - 1].bottom };
}

/** `order` (a full list of ids) with `id` moved in front of `beforeId`
 *  (null = last). Unknown ids leave it as it was. */
export function moveBefore(order, id, beforeId) {
  if (!order.includes(id) || id === beforeId) return order;
  const rest = order.filter((x) => x !== id);
  if (beforeId == null) return [...rest, id];
  const at = rest.indexOf(beforeId);
  if (at < 0) return order;
  rest.splice(at, 0, id);
  return rest;
}
