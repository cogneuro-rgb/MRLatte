// The panel layout as one tree (owner, 27 Nov: "modular design ... find a
// solution that will work in all cases"). The model modular docking systems
// share (VS Code's editor grid, Dockview, egui_dock): every node is
//   - a split: a row or column of children sharing its length by fraction,
//   - a group: one or more panels, shown as tabs, or
//   - the viewer: exactly one, never tabbed with anything.
// A drop always means one of two things: split a tile on one of its sides
// (the new group takes that half), or add a tab to a group. Nothing rewrites
// the tree behind the user's back: what you see is the structure. Floating
// cards are groups too (a card with several panels has tabs).
//
// A preset's layout: { v: 2, root, floats: [{ id, x, y, w?, h?, group }], toolbar? }
// Pure functions only; every operation returns a new, normalised layout.
import { PANEL_KINDS, isSectionKind, isTestKind } from "@/lib/panelLayout";

export const V = 2;
export const ZONES = ["center", "left", "right", "top", "bottom"];
export const EDGES = ["left", "right", "top", "bottom"];
// Panels that live in the tree (the toolbar stays with the viewer).
export const isTreeKind = (k) => (PANEL_KINDS.includes(k) && k !== "toolbar") || isSectionKind(k) || isTestKind(k);
// A new split gives the newcomer this share of the tile it splits; a drop on
// the root's edge, this share of everything.
export const SPLIT_SHARE = 0.5;
export const ROOT_SHARE = 0.25;

const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const VIEWER = { type: "viewer" };
export const emptyLayout = () => ({ v: V, root: { type: "viewer" }, floats: [] });
export const isTreeLayout = (x) => !!x && typeof x === "object" && x.v === V;

// ---------------------------------------------------------------------------
// Cleaning and normalising

/** A stored layout made safe: unknown kinds dropped, every panel once,
 *  groups non-empty, splits of two or more children with sizes summing to 1,
 *  no split inside a split of the same direction, exactly one viewer. */
export function cleanTree(raw) {
  if (!isTreeLayout(raw)) return emptyLayout();
  const seen = new Set();
  const ids = new Set();
  const group = (g) => {
    if (!g || g.type !== "group") return null;
    const panels = (Array.isArray(g.panels) ? g.panels : []).filter((k) => isTreeKind(k) && !seen.has(k));
    panels.forEach((k) => seen.add(k));
    if (!panels.length) return null;
    let id = typeof g.id === "string" && /^g\d{1,7}$/.test(g.id) && !ids.has(g.id) ? g.id : null;
    if (!id) { let n = 1; while (ids.has(`g${n}`)) n++; id = `g${n}`; }
    ids.add(id);
    const out = { type: "group", id, panels, active: panels.includes(g.active) ? g.active : panels[0] };
    if (g.collapsed === true) out.collapsed = true;
    return out;
  };
  let viewers = 0;
  const node = (n) => {
    if (!n || typeof n !== "object") return null;
    if (n.type === "viewer") { viewers++; return viewers === 1 ? { type: "viewer" } : null; }
    if (n.type === "group") return group(n);
    if (n.type !== "split" || !Array.isArray(n.children)) return null;
    const dir = n.dir === "col" ? "col" : "row";
    const sizes = Array.isArray(n.sizes) ? n.sizes : [];
    return { type: "split", dir, children: n.children.map(node), sizes: n.children.map((_, i) => (isNum(sizes[i]) && sizes[i] > 0 ? sizes[i] : 1)) };
  };
  let root = node(raw.root);
  const floats = (Array.isArray(raw.floats) ? raw.floats : []).map((f) => {
    if (!f || !isNum(f.x) || !isNum(f.y)) return null;
    const g = group(f.group);
    if (!g) return null;
    const out = { id: g.id, x: Math.round(f.x), y: Math.round(f.y), group: g };
    if (isNum(f.w) && f.w > 0) out.w = Math.round(f.w);
    if (isNum(f.h) && f.h > 0) out.h = Math.round(f.h);
    return out;
  }).filter(Boolean);
  root = normalizeNode(root);
  if (!viewers || !hasViewer(root)) root = root ? { type: "split", dir: "row", children: [{ ...VIEWER }, root], sizes: [0.7, 0.3] } : { ...VIEWER };
  const out = { v: V, root: normalizeNode(root), floats };
  if (["left", "right", "bottom"].includes(raw.toolbar)) out.toolbar = raw.toolbar;
  return out;
}

const hasViewer = (n) => !!n && (n.type === "viewer" || (n.type === "split" && n.children.some(hasViewer)));

/** Drop nulls and empty groups, collapse one-child splits, flatten same-
 *  direction nesting, renormalise sizes. */
function normalizeNode(n) {
  if (!n) return null;
  if (n.type !== "split") return n.type === "group" && !n.panels.length ? null : n;
  const kids = [];
  const sizes = [];
  n.children.forEach((c, i) => {
    const m = normalizeNode(c);
    if (!m) return;
    const s = isNum(n.sizes[i]) && n.sizes[i] > 0 ? n.sizes[i] : 1;
    if (m.type === "split" && m.dir === n.dir) {
      const tot = m.sizes.reduce((a, b) => a + b, 0) || 1;
      m.children.forEach((cc, j) => { kids.push(cc); sizes.push((s * m.sizes[j]) / tot); });
    } else {
      kids.push(m);
      sizes.push(s);
    }
  });
  if (!kids.length) return null;
  if (kids.length === 1) return kids[0];
  const tot = sizes.reduce((a, b) => a + b, 0);
  // Already normal: left exactly as it is (so storing and reading it back
  // changes nothing).
  if (Math.abs(tot - 1) < 1e-9) return { type: "split", dir: n.dir, children: kids, sizes };
  // (How small a tile may get on screen is the renderer's call, in px.)
  return { type: "split", dir: n.dir, children: kids, sizes: sizes.map((x) => x / tot) };
}

// ---------------------------------------------------------------------------
// Finding things

/** Every group in the tree and the floats: [{ group, path | null, float | null }]. */
export function groupsIn(t) {
  const out = [];
  const walk = (n, path) => {
    if (n.type === "group") out.push({ group: n, path, float: null });
    else if (n.type === "split") n.children.forEach((c, i) => walk(c, [...path, i]));
  };
  walk(t.root, []);
  for (const f of t.floats) out.push({ group: f.group, path: null, float: f.id });
  return out;
}

/** Where `kind` is: { group, path, float } or null (at home). */
export const findPanel = (t, kind) => groupsIn(t).find((g) => g.group.panels.includes(kind)) || null;
export const findGroup = (t, id) => groupsIn(t).find((g) => g.group.id === id) || null;
/** Every panel placed (tree and floats). */
export const placedKinds = (t) => groupsIn(t).flatMap((g) => g.group.panels);
export const viewerPath = (t) => {
  let found = null;
  const walk = (n, path) => {
    if (n.type === "viewer") found = path;
    else if (n.type === "split") n.children.forEach((c, i) => walk(c, [...path, i]));
  };
  walk(t.root, []);
  return found;
};
export const nodeAt = (t, path) => path.reduce((n, i) => n.children[i], t.root);

const nextId = (t) => {
  const used = new Set(groupsIn(t).map((g) => g.group.id));
  let n = 1;
  while (used.has(`g${n}`)) n++;
  return `g${n}`;
};

// A copy of the tree with the node at `path` replaced by fn(node).
function replaceAt(node, path, fn) {
  if (!path.length) return fn(node);
  const [i, ...rest] = path;
  const children = node.children.slice();
  children[i] = replaceAt(children[i], rest, fn);
  return { ...node, children };
}
const finish = (t) => cleanTree({ ...t, v: V });

// ---------------------------------------------------------------------------
// Operations

/** `kinds` out of wherever they are (put back home). */
export function removePanels(t, kinds) {
  const drop = (g) => {
    const panels = g.panels.filter((k) => !kinds.includes(k));
    return { ...g, panels, active: panels.includes(g.active) ? g.active : panels[0] };
  };
  const walk = (n) => (n.type === "group" ? drop(n) : n.type === "split" ? { ...n, children: n.children.map(walk) } : n);
  return finish({ ...t, root: walk(t.root), floats: t.floats.map((f) => ({ ...f, group: drop(f.group) })) });
}

/**
 * `kinds` (in this order, the first shown) docked at `target`:
 *   { group, zone: "center", index? }  tabs in that group (at index)
 *   { group, zone: edge }               that group split: the new group takes that side
 *   { viewer: true, zone: edge }        the viewer split the same way
 *   { root: edge }                      the whole layout wrapped: that full side
 *   { float: { x, y, w?, h? } }         a new floating card
 * A drop onto the group the panels came from, when they are all of it, is a
 * no-op (nothing would be left to split).
 */
export function dockPanels(t, kinds, target) {
  const ks = [...new Set(kinds)].filter(isTreeKind);
  if (!ks.length || !target) return t;
  const fresh = { type: "group", id: null, panels: ks, active: ks[0] };
  if (target.group) {
    const g = findGroup(t, target.group);
    if (!g) return t;
    if (g.group.panels.every((k) => ks.includes(k))) {
      // Dropped on its own group: a tab reorder at most.
      if (target.zone !== "center") return t;
    }
  }
  let next = removePanels(t, ks.filter((k) => !(target.group && target.zone === "center" && findGroup(t, target.group)?.group.panels.includes(k))));
  if (target.float) {
    const id = nextId(next);
    const f = { id, x: target.float.x, y: target.float.y, group: { ...fresh, id } };
    if (isNum(target.float.w)) f.w = target.float.w;
    if (isNum(target.float.h)) f.h = target.float.h;
    return finish({ ...next, floats: [...next.floats, f] });
  }
  fresh.id = nextId(next);
  if (target.root) {
    const edge = target.root;
    const dir = edge === "left" || edge === "right" ? "row" : "col";
    const first = edge === "left" || edge === "top";
    return finish({
      ...next,
      root: { type: "split", dir, children: first ? [fresh, next.root] : [next.root, fresh], sizes: first ? [ROOT_SHARE, 1 - ROOT_SHARE] : [1 - ROOT_SHARE, ROOT_SHARE] },
    });
  }
  const zone = ZONES.includes(target.zone) ? target.zone : "center";
  // Locate the target node again (the removal may have moved it).
  let path = null;
  let floatId = null;
  if (target.viewer) path = viewerPath(next);
  else {
    const g = findGroup(next, target.group);
    if (!g) return finish(next);
    path = g.path;
    floatId = g.float;
  }
  if (zone === "center" || floatId) {
    if (target.viewer) return t; // the viewer is never tabbed
    const into = (g) => {
      const rest = g.panels.filter((k) => !ks.includes(k));
      const at = isNum(target.index) ? Math.max(0, Math.min(rest.length, Math.round(target.index))) : rest.length;
      const panels = [...rest.slice(0, at), ...ks, ...rest.slice(at)];
      return { ...g, panels, active: ks[0], collapsed: g.collapsed };
    };
    if (floatId) return finish({ ...next, floats: next.floats.map((f) => (f.id === floatId ? { ...f, group: into(f.group) } : f)) });
    return finish({ ...next, root: replaceAt(next.root, path, into) });
  }
  const dir = zone === "left" || zone === "right" ? "row" : "col";
  const first = zone === "left" || zone === "top";
  const s = SPLIT_SHARE;
  return finish({
    ...next,
    root: replaceAt(next.root, path, (n) => ({
      type: "split", dir, children: first ? [fresh, n] : [n, fresh], sizes: first ? [s, 1 - s] : [1 - s, s],
    })),
  });
}

/** A whole group (all its tabs) moved to `target`, keeping its tab order,
 *  its shown tab and (if it stays a group of its own) whether it is collapsed. */
export function moveGroup(t, groupId, target) {
  const g = findGroup(t, groupId);
  if (!g) return t;
  const ks = g.group.panels;
  const next = dockPanels(t, ks, target);
  const p = findPanel(next, ks[0]);
  if (!p) return next;
  const own = p.group.panels.length === ks.length;
  return updateGroup(next, p.group.id, (x) => ({ ...x, active: g.group.active, ...(own && g.group.collapsed ? { collapsed: true } : {}) }));
}

/** A group changed by fn (in the tree or a float). */
export function updateGroup(t, id, fn) {
  const walk = (n) => (n.type === "group" ? (n.id === id ? fn(n) : n) : n.type === "split" ? { ...n, children: n.children.map(walk) } : n);
  return finish({ ...t, root: walk(t.root), floats: t.floats.map((f) => (f.group.id === id ? { ...f, group: fn(f.group) } : f)) });
}

export const activate = (t, kind) => {
  const p = findPanel(t, kind);
  return p && p.group.active !== kind ? updateGroup(t, p.group.id, (g) => ({ ...g, active: kind })) : t;
};
export const setCollapsed = (t, id, on) => updateGroup(t, id, (g) => {
  const { collapsed: _c, ...rest } = g;
  return on ? { ...rest, collapsed: true } : rest;
});

/** The split at `path` with new `sizes` (fractions; renormalised). */
export function setSizes(t, path, sizes) {
  const n = nodeAt(t, path);
  if (!n || n.type !== "split" || sizes.length !== n.children.length || !sizes.every((s) => isNum(s) && s > 0)) return t;
  return finish({ ...t, root: replaceAt(t.root, path, (x) => ({ ...x, sizes })) });
}
export function equalize(t, path) {
  const n = nodeAt(t, path);
  return n?.type === "split" ? setSizes(t, path, n.children.map(() => 1)) : t;
}

/** A floating card moved or resized. */
export const moveFloat = (t, id, box) => finish({
  ...t, floats: t.floats.map((f) => (f.id === id ? { ...f, x: box.x, y: box.y, ...(isNum(box.w) ? { w: box.w } : {}), ...(isNum(box.h) ? { h: box.h } : {}) } : f)),
});

/** Two panels change places; a panel at home takes the other's place and sends it home. */
export function swapPanels(t, a, b) {
  if (a === b || !isTreeKind(a) || !isTreeKind(b)) return t;
  const pa = findPanel(t, a);
  const pb = findPanel(t, b);
  if (!pa && !pb) return t;
  const sw = (g) => ({ ...g, panels: g.panels.map((k) => (k === a ? b : k === b ? a : k)), active: g.active === a ? b : g.active === b ? a : g.active });
  const walk = (n) => (n.type === "group" ? sw(n) : n.type === "split" ? { ...n, children: n.children.map(walk) } : n);
  // (One at home: it takes the other's place, and the other, mapped into
  // nothing, is home.)
  return finish({ ...t, root: walk(t.root), floats: t.floats.map((f) => ({ ...f, group: sw(f.group) })) });
}

// ---------------------------------------------------------------------------
// Checking (tests, the stress tool)

/** Every way a layout can be wrong; [] when it is sound. */
export function problems(t) {
  const out = [];
  let viewers = 0;
  const seen = new Set();
  const walk = (n, path, parentDir) => {
    if (n.type === "viewer") { viewers++; return; }
    if (n.type === "group") {
      if (!n.panels.length) out.push(`empty group at ${path}`);
      if (!n.panels.includes(n.active)) out.push(`group ${n.id} shows a panel it doesn't hold`);
      for (const k of n.panels) { if (seen.has(k)) out.push(`${k} twice`); seen.add(k); }
      return;
    }
    if (n.children.length < 2) out.push(`split with ${n.children.length} child at ${path}`);
    if (n.dir === parentDir) out.push(`split inside a split of the same direction at ${path}`);
    const sum = n.sizes.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 1) > 1e-6) out.push(`sizes sum to ${sum} at ${path}`);
    n.children.forEach((c, i) => walk(c, [...path, i], n.dir));
  };
  walk(t.root, [], null);
  for (const f of t.floats) walk(f.group, ["float", f.id], null);
  if (viewers !== 1) out.push(`${viewers} viewers`);
  return out;
}

// ---------------------------------------------------------------------------
// From the side-based layouts stored before 27 Nov

const SIDE_KEYS = ["left", "right", "top", "bottom", "innerLeft", "innerRight", "outerTop", "outerBottom", "innerTop", "innerBottom"];

/** An old preset layout ({ kind: { dock: side, lane, order, weight, form }, _docks, _groups }) as a tree:
 *  outer areas wrap the whole layout, inner ones hug the viewer, as they were
 *  on screen. A lane of tabs is one group; a stacked lane a column of groups;
 *  a lane of icons a collapsed group. Floats and floating groups carry over. */
export function fromSides(old) {
  if (!old || typeof old !== "object") return emptyLayout();
  if (isTreeLayout(old)) return cleanTree(old);
  const placed = Object.entries(old).filter(([k, p]) => isTreeKind(k) && p && typeof p === "object");
  const sizes = old._docks || {};
  const lanes = (side) => {
    const ps = placed.filter(([, p]) => p.dock === side)
      .sort(([ka, a], [kb, b]) => (a.lane || 0) - (b.lane || 0) || (a.order || 0) - (b.order || 0) || (ka < kb ? -1 : 1));
    const by = new Map();
    for (const [k, p] of ps) {
      const l = p.lane || 0;
      if (!by.has(l)) by.set(l, { kinds: [], form: p.form || "auto" });
      by.get(l).kinds.push(k);
    }
    return [...by.values()];
  };
  let gid = 0;
  const grp = (kinds, collapsed) => ({ type: "group", id: `g${++gid}`, panels: kinds, active: kinds[0], ...(collapsed ? { collapsed: true } : {}) });
  // One side's area: its lanes across, each lane's panels along it.
  const area = (side) => {
    const ls = lanes(side);
    if (!ls.length) return null;
    const vertical = ["left", "right", "innerLeft", "innerRight"].includes(side);
    const laneNode = (l) => (l.form === "tabs" || l.form === "icons" || l.kinds.length === 1
      ? grp(l.kinds, l.form === "icons")
      : { type: "split", dir: vertical ? "col" : "row", children: l.kinds.map((k) => grp([k])), sizes: l.kinds.map(() => 1) });
    const nodes = ls.map(laneNode);
    return nodes.length === 1 ? nodes[0] : { type: "split", dir: vertical ? "row" : "col", children: nodes, sizes: nodes.map(() => 1) };
  };
  // Its share of the layout: its stored thickness against a typical window.
  const share = (side, total) => Math.min(0.45, Math.max(0.12, (sizes[side] || (side.endsWith("eft") || side.endsWith("ight") ? 300 : 180)) / total));
  const wrap = (center, before, after, dir, sb, sa, total) => {
    const a = area(before);
    const b = area(after);
    if (!a && !b) return center;
    const kids = [];
    const sz = [];
    if (a) { kids.push(a); sz.push(share(sb, total)); }
    kids.push(center); sz.push(1);
    if (b) { kids.push(b); sz.push(share(sa, total)); }
    const rest = 1 - sz.reduce((x, y, i) => x + (kids[i] === center ? 0 : y), 0);
    return { type: "split", dir, children: kids, sizes: sz.map((s, i) => (kids[i] === center ? Math.max(0.2, rest) : s)) };
  };
  let n = { type: "viewer" };
  n = wrap(n, "innerTop", "innerBottom", "col", "innerTop", "innerBottom", 900);
  n = wrap(n, "innerLeft", "innerRight", "row", "innerLeft", "innerRight", 1400);
  n = wrap(n, "top", "bottom", "col", "top", "bottom", 900);
  n = wrap(n, "left", "right", "row", "left", "right", 1400);
  n = wrap(n, "outerTop", "outerBottom", "col", "outerTop", "outerBottom", 900);
  const floats = [];
  for (const [k, p] of placed) {
    if (p.dock === "float" && isNum(p.x) && isNum(p.y)) floats.push({ id: `g${++gid}`, x: p.x, y: p.y, w: p.w, h: p.h, group: grp([k]) });
  }
  for (const [g, box] of Object.entries(old._groups || {})) {
    const ks = placed.filter(([, p]) => p.dock === "group" && p.group === g).sort(([, a], [, b]) => (a.order || 0) - (b.order || 0)).map(([k]) => k);
    if (ks.length && box && isNum(box.x) && isNum(box.y)) floats.push({ id: `g${++gid}`, x: box.x, y: box.y, w: box.w, h: box.h, group: grp(ks) });
  }
  const toolbar = old.toolbar && SIDE_KEYS.includes(old.toolbar.dock) ? old.toolbar.dock : undefined;
  return cleanTree({ v: V, root: n, floats, ...(toolbar ? { toolbar } : {}) });
}

/** A preset's layout as a tree, whatever was stored. */
export const treeOf = (layouts, preset) => fromSides(layouts?.[preset] || null);

// ---------------------------------------------------------------------------
// Laying the tree out in pixels (what DockTree draws). Pure, so every case can
// be tested: the boxes always fill the space exactly, never overlap and never
// leave it. Each split shares its length by its sizes, keeping each child's
// floor; with too little room the viewer keeps its floor first and the rest
// shrink in proportion; with less still, everything shrinks in proportion.

export const LAYOUT = {
  sash: 6,
  strip: 34,          // a collapsed group: a strip of icons
  bar: 30,            // a group's tab bar
  hard: 28,           // the least a tile shrinks to before the viewer gives way
  group: { w: 150, h: 96 },
  viewer: { w: 320, h: 260 },
};

/** The least length `n` needs along `dir` ("row": width, "col": height). */
export function minAlong(n, dir, C = LAYOUT) {
  if (n.type === "viewer") return dir === "row" ? C.viewer.w : C.viewer.h;
  if (n.type === "group") return n.collapsed ? C.strip : dir === "row" ? C.group.w : C.group.h;
  const ms = n.children.map((c) => minAlong(c, dir, C));
  return n.dir === dir ? ms.reduce((a, b) => a + b, 0) + (ms.length - 1) * C.sash : Math.max(...ms);
}
const holdsViewer = (n) => n.type === "viewer" || (n.type === "split" && n.children.some(holdsViewer));

// Whole pixels that add up to exactly `total`, as close to `xs` as can be.
function roundTo(xs, total) {
  const fl = xs.map((x) => Math.max(0, Math.floor(x)));
  let left = total - fl.reduce((a, b) => a + b, 0);
  const order = xs.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && order.length; k = (k + 1) % order.length, left--) fl[order[k][1]]++;
  for (let k = 0; left < 0; k = (k + 1) % fl.length) if (fl[k] > 0) { fl[k]--; left++; }
  return fl;
}

/** How a split's `avail` px go to its children. */
export function shareLength(avail, children, sizes, dir, C = LAYOUT) {
  const n = children.length;
  const fixed = children.map((c) => (c.type === "group" && c.collapsed ? C.strip : null));
  const sumFixed = fixed.reduce((a, f) => a + (f || 0), 0);
  if (sumFixed >= avail) {
    // Not even room for the strips: everything in proportion.
    const mins = children.map((c, i) => fixed[i] ?? minAlong(c, dir, C));
    const s = mins.reduce((a, b) => a + b, 0) || 1;
    return roundTo(mins.map((m) => (m * avail) / s), Math.max(0, avail));
  }
  const flexAvail = avail - sumFixed;
  const idx = children.map((_, i) => i).filter((i) => fixed[i] == null);
  const mins = {};
  for (const i of idx) mins[i] = minAlong(children[i], dir, C);
  const sumMins = idx.reduce((a, i) => a + mins[i], 0);
  const px = new Array(n).fill(0);
  if (sumMins <= flexAvail) {
    // Each its share; any that would fall under its floor gets the floor, and
    // the rest share what is left.
    let pool = idx.slice();
    let room = flexAvail;
    for (let guard = 0; guard < n + 1; guard++) {
      const w = pool.reduce((a, i) => a + sizes[i], 0) || 1;
      const under = pool.filter((i) => (sizes[i] / w) * room < mins[i]);
      if (!under.length) { for (const i of pool) px[i] = (sizes[i] / w) * room; break; }
      for (const i of under) { px[i] = mins[i]; room -= mins[i]; }
      pool = pool.filter((i) => !under.includes(i));
      if (!pool.length) break;
    }
  } else {
    const v = idx.find((i) => holdsViewer(children[i]));
    const rest = idx.filter((i) => i !== v);
    const sumRest = rest.reduce((a, i) => a + mins[i], 0);
    if (v != null && rest.length) {
      // The viewer first: it keeps its floor if the others can shrink to a
      // bare header (C.hard) each, else as much as that leaves; the others
      // share the rest in proportion.
      const keep = Math.max(0, Math.min(mins[v], flexAvail - rest.length * C.hard));
      px[v] = keep;
      for (const i of rest) px[i] = (mins[i] * (flexAvail - keep)) / (sumRest || 1);
    } else {
      for (const i of idx) px[i] = (mins[i] * flexAvail) / (sumMins || 1);
    }
  }
  for (let i = 0; i < n; i++) if (fixed[i] != null) px[i] = fixed[i];
  return roundTo(px, avail);
}

/**
 * Every tile's box and every sash's, for the tree `root` in a W × H space:
 * { tiles: [{ id, type: "group" | "viewer", collapsed, across, x, y, w, h, body }],
 *   sashes: [{ path, index, dir, x, y, w, h, a, b }] } (a, b: the lengths of
 * the two children either side). `body` is where a group's panels go (under
 * its tab bar); `across` is the direction of the split it is in.
 */
export function layoutTree(root, W, H, C = LAYOUT) {
  const tiles = [];
  const sashes = [];
  const place = (n, x, y, w, h, path, parentDir) => {
    if (n.type !== "split") {
      const t = { id: n.type === "viewer" ? "viewer" : n.id, type: n.type, collapsed: !!n.collapsed, across: parentDir || null, x, y, w, h };
      if (n.type === "group" && !n.collapsed) t.body = { x, y: y + C.bar, w, h: Math.max(0, h - C.bar) };
      tiles.push(t);
      return;
    }
    const row = n.dir === "row";
    const len = row ? w : h;
    // (In a space smaller than its sashes, the sashes shrink too.)
    const gaps = n.children.length - 1;
    const sash = Math.min(C.sash, Math.floor(len / Math.max(1, gaps)));
    const avail = Math.max(0, len - gaps * sash);
    const px = shareLength(avail, n.children, n.sizes, n.dir, C);
    let at = row ? x : y;
    n.children.forEach((c, i) => {
      if (i > 0) {
        const s = { path, index: i, dir: n.dir, a: px[i - 1], b: px[i] };
        sashes.push(row ? { ...s, x: at, y, w: sash, h } : { ...s, x, y: at, w, h: sash });
        at += sash;
      }
      if (row) place(c, at, y, px[i], h, [...path, i], n.dir);
      else place(c, x, at, w, px[i], [...path, i], n.dir);
      at += px[i];
    });
  };
  place(root, 0, 0, Math.max(0, Math.round(W)), Math.max(0, Math.round(H)), [], null);
  return { tiles, sashes };
}
