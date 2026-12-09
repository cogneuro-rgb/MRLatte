import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { AppWindow, ChevronsDownUp, Crosshair, GripVertical, SlidersHorizontal, Undo2, X } from "lucide-react";
import { getPref, usePrefSelector, usePreference, writePref } from "@/lib/preferences";
import { clampFloat, snapMove, snapResize } from "@/lib/panelLayout";
import {
  activate, dockPanels, emptyLayout, equalize, findPanel, groupsIn, isTreeKind, layoutTree, minAlong, moveFloat, moveGroup, nodeAt,
  removePanels, setCollapsed, setSizes, swapPanels, treeOf,
} from "@/lib/dockTree";

// Movable panels (Preferences ▸ Sidebar ▸ Panels). The layout is one tree
// (lib/dockTree.js, owner 27 Nov: "modular design"): rows and columns of
// tiles, each tile a group of panels shown as tabs, and the viewer one tile
// among them. Dragging a panel (its sidebar grip, its tab) shows exactly what a
// drop does: over a tile, its middle adds a tab and its sides split it; along
// the edge of the whole layout, a full-height or full-width tile; over a
// floating card, a tab in it; anywhere else, a floating card of its own.
// Sashes between tiles resize them. A panel's React content is the same
// everywhere: only where it is portalled changes.

// Two contexts, so a layout change re-renders the tree and not every panel
// that is merely dockable: DockApi holds actions and never changes;
// DockContext holds the tree's state. A panel learns about its own slot
// through a small store (useDockSlot).
const DockContext = createContext(null);
const DockApi = createContext(null);
const noSubscribe = () => () => {};
const PANEL_ICON = { inspector: SlidersHorizontal, readout: Crosshair };
const ALLOW_PREF = { inspector: "movableInspector", toolbar: "movableToolbar", readout: "movableReadout" };
// How deep the band along the layout's edge that docks a full side (px). Tile
// sizes and floors are lib/dockTree.js LAYOUT.
const ROOT_BAND = 18;
const presetNow = () => getPref("activePreset") || "default";

/** Change this preset's tree. */
function writeTree(fn) {
  const all = getPref("panelLayouts") || {};
  const preset = presetNow();
  const next = fn(treeOf(all, preset));
  writePref("panelLayouts", { ...all, [preset]: next });
}

export function DockProvider({ children }) {
  const [movable] = usePreference("movablePanels");
  const [layouts] = usePreference("panelLayouts");
  const [activePreset] = usePreference("activePreset");
  const [locked] = usePreference("panelsLocked");
  const preset = activePreset || "default";
  const tree = useMemo(() => (movable ? treeOf(layouts, preset) : emptyLayout()), [movable, layouts, preset]);
  const [present, setPresentState] = useState({});
  const [meta, setMetaState] = useState({});
  const [flash, setFlash] = useState(null);
  const slotsRef = useRef({});
  const slotSubs = useRef(new Set());
  const grips = useRef({});
  const setSlot = useCallback((key, el) => {
    if ((slotsRef.current[key] || null) === (el || null)) return;
    slotsRef.current = { ...slotsRef.current, [key]: el };
    slotSubs.current.forEach((f) => f());
  }, []);
  const subscribeSlots = useCallback((f) => { slotSubs.current.add(f); return () => slotSubs.current.delete(f); }, []);
  const getSlot = useCallback((key) => slotsRef.current[key] || null, []);
  const setPresent = useCallback((key, on) => setPresentState((p) => (!!p[key] === !!on ? p : { ...p, [key]: !!on })), []);
  const setMeta = useCallback((key, m) => setMetaState((all) => (all[key]?.title === m.title && all[key]?.icon === m.icon ? all : { ...all, [key]: m })), []);
  const act = useCallback((fn) => writeTree(fn), []);
  // Show `kind` where it is: its tab comes forward, a collapsed group opens,
  // and it glows once.
  const reveal = useCallback((kind) => {
    writeTree((t) => {
      const p = findPanel(t, kind);
      if (!p) return t;
      const t2 = activate(t, kind);
      return p.group.collapsed ? setCollapsed(t2, p.group.id, false) : t2;
    });
    setFlash({ kind, n: Date.now() });
  }, []);
  useEffect(() => {
    if (!flash) return undefined;
    const t = setTimeout(() => setFlash(null), 900);
    return () => clearTimeout(t);
  }, [flash]);
  // A panel just dropped as a tab is the tab shown.
  useEffect(() => {
    const on = (e) => reveal(e.detail);
    window.addEventListener(REVEAL_EVENT, on);
    return () => window.removeEventListener(REVEAL_EVENT, on);
  }, [reveal]);
  // Docking from the keyboard. Ctrl+Alt+Shift+arrow docks the panel that has
  // the focus along that edge of the whole layout, +F floats it, +Backspace
  // puts it back; Ctrl+Alt+arrow collapses or opens the tiles on that side of
  // the viewer; Ctrl+Alt+L locks the layout.
  useEffect(() => {
    if (!movable) return undefined;
    const key = (e) => {
      if (!e.ctrlKey || !e.altKey || e.metaKey) return;
      const edge = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" }[e.key];
      const k = e.key.toLowerCase();
      if (!e.shiftKey && k === "l") { e.preventDefault(); writePref("panelsLocked", !getPref("panelsLocked")); return; }
      if (!e.shiftKey && edge) { e.preventDefault(); toggleSide(edge); return; }
      if (!e.shiftKey || getPref("panelsLocked")) return;
      const kind = focusedPanel();
      if (!kind || !isTreeKind(kind)) return;
      if (edge) { e.preventDefault(); writeTree((t) => dockPanels(t, [kind], { root: edge })); }
      else if (k === "f") {
        e.preventDefault();
        writeTree((t) => dockPanels(t, [kind], { float: { x: Math.round(window.innerWidth / 2 - 170), y: Math.round(window.innerHeight / 2 - 180), w: 340, h: 360 } }));
      } else if (e.key === "Backspace" || e.key === "Home") { e.preventDefault(); writeTree((t) => removePanels(t, [kind])); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [movable]);

  const api = useMemo(() => ({ setSlot, getSlot, subscribeSlots, setPresent, setMeta, reveal, grips, act }),
    [setSlot, getSlot, subscribeSlots, setPresent, setMeta, reveal, act]);
  const value = useMemo(() => ({ ...api, tree, present, meta, flash, locked: !!locked, movable: !!movable }),
    [api, tree, present, meta, flash, locked, movable]);
  return (
    <DockApi.Provider value={api}>
      <DockContext.Provider value={value}>{children}</DockContext.Provider>
    </DockApi.Provider>
  );
}

const REVEAL_EVENT = "mrlatte-dock-reveal";
const TOGGLE_EVENT = "mrlatte-dock-toggle-side";
// After a drop that made `kind` a tab: show it once the tree has re-rendered.
const dockedAsTab = (kind) => setTimeout(() => window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: kind })), 0);
/** Collapse (or open again) every tile on one side of the viewer. */
export const toggleSide = (edge) => window.dispatchEvent(new CustomEvent(TOGGLE_EVENT, { detail: edge }));

// The panel the keyboard focus is in: docked, floating, its tab, or a sidebar section.
function focusedPanel() {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  return el.closest?.("[data-dock-slot]")?.dataset.dockSlot
    || el.closest?.("[data-tab-kind]")?.dataset.tabKind
    || el.closest?.("[data-section]")?.dataset.testid
    || el.closest?.("[data-movable]")?.dataset.movable
    || null;
}

/** Show a docked panel (its tab, its collapsed group) and make it glow once. */
export function useRevealPanel() {
  return useContext(DockApi)?.reveal || null;
}

/** The element `kind` is portalled into while docked (`on`), or null. Also
 *  tells the tree it is there (a panel that isn't shows no tab). */
export function useDockSlot(kind, on) {
  const api = useContext(DockApi);
  const setPresent = api?.setPresent;
  useEffect(() => {
    if (!setPresent) return undefined;
    setPresent(kind, !!on);
    return () => setPresent(kind, false);
  }, [setPresent, kind, on]);
  const el = useSlotEl(api, on ? kind : null);
  return on ? el : null;
}

function useSlotEl(api, key) {
  const read = () => (api && key ? api.getSlot(key) : null);
  return useSyncExternalStore(api?.subscribeSlots || noSubscribe, read, read);
}

// Where the pointer sits on a floating card's header when it is dropped.
const GRIP_DX = 16;
const GRIP_DY = 14;
// A press that moves less than this is a click, not a drag.
const DRAG_SLOP = 4;
const windowSize = () => ({ w: window.innerWidth, h: window.innerHeight });
// Below the title bar when there is one (the desktop app's own, 40px).
const topEdge = () => (document.querySelector('[data-testid="app-titlebar"]') ? 40 : 0);
/** The top-left of a card dropped with its header grip under `p` {x, y}. */
export const floatAt = (p, size) => clampFloat(p.x - GRIP_DX, p.y - GRIP_DY, size, windowSize(), topEdge());

/** Where `kind` is ("home", "tree", "float"; for the toolbar its viewer side)
 *  and how to change it. `prefKey`: its switch under Preferences ▸ Panels. */
export function usePlacement(kind, prefKey) {
  const [movable] = usePreference("movablePanels");
  const [kindOn] = usePreference(prefKey);
  const [activePreset] = usePreference("activePreset");
  const preset = activePreset || "default";
  const allowed = !!(movable && kindOn);
  // Only this panel's place: a change elsewhere doesn't re-render it.
  const where = usePrefSelector("panelLayouts", (all) => {
    const t = treeOf(all, preset);
    if (kind === "toolbar") return t.toolbar || "home";
    const p = findPanel(t, kind);
    return !p ? "home" : p.float ? "float" : "tree";
  });
  const placement = useMemo(() => ({ dock: allowed ? where : "home" }), [allowed, where]);
  const dispatch = useCallback((a) => {
    if (kind === "toolbar") {
      if (a.type === "toolbar" || a.type === "home") {
        writeTree((t) => {
          const { toolbar: _old, ...rest } = t;
          return a.type === "toolbar" && a.side !== "top" ? { ...rest, toolbar: a.side } : rest;
        });
      }
      return;
    }
    if (a.type === "home") writeTree((t) => removePanels(t, [kind]));
    else if (a.type === "target") writeTree((t) => dockPanels(t, [kind], a.target));
    else if (a.type === "float") writeTree((t) => dockPanels(t, [kind], { float: { x: a.x, y: a.y, w: a.w, h: a.h } }));
    else if (a.type === "swap") writeTree((t) => swapPanels(t, kind, a.with));
  }, [kind]);
  return { allowed, placement, dispatch };
}

/** The usual drop: as the target says, or floating where it was let go. */
export function dropPanel(dispatch, target, p, size) {
  if (target?.type === "tree") { dispatch({ type: "target", target: target.target }); return; }
  if (target?.type === "swap") { dispatch({ type: "swap", with: target.with }); return; }
  if (target?.type === "toolbar") { dispatch({ type: "toolbar", side: target.side }); return; }
  if (target?.type === "none") return;
  const w = size?.w || 340;
  const h = size?.h || 360;
  const pos = floatAt(p, { w, h });
  dispatch({ type: "float", x: pos.x, y: pos.y, w, h });
}

// ---------------------------------------------------------------------------
// What a drop at (x, y) would do

const rectOf = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height });
const STICKY = 12;
const EDGE_NAME = { left: "left", right: "right", top: "top", bottom: "bottom" };

/** Which part of a tile `r` the pointer is in: its middle ("center", only
 *  when `center` is allowed) or the side it is nearest to. The sides are the
 *  outer quarter of the tile (at least 28 px); `prev` holds until the pointer
 *  is clearly elsewhere, so the preview doesn't flicker. */
export function zoneIn(r, x, y, { center = true, prev = null } = {}) {
  const bw = Math.max(28, r.width * 0.25);
  const bh = Math.max(28, r.height * 0.25);
  const d = { left: x - r.left, right: r.right - x, top: y - r.top, bottom: r.bottom - y };
  const inner = (m) => d.left > bw - m && d.right > bw - m && d.top > bh - m && d.bottom > bh - m;
  // Nearest side, weighing each by the band it has (a wide tile's sides and a
  // tall one's ends count the same).
  const rel = { left: d.left / bw, right: d.right / bw, top: d.top / bh, bottom: d.bottom / bh };
  const edge = Object.keys(rel).reduce((a, b) => (rel[b] < rel[a] ? b : a));
  const zone = center && inner(0) ? "center" : edge;
  if (!prev || prev === zone) return zone;
  // (inner(m): inside the middle widened by m px; narrowed when m < 0.)
  if (prev === "center") return center && inner(STICKY) ? "center" : zone;
  if (zone === "center") return inner(-STICKY) ? zone : prev;
  // Between two sides: keep the previous one while it is nearly as near.
  return rel[prev] - rel[edge] <= STICKY / Math.min(bw, bh) ? prev : zone;
}

const titleOf = (k) => document.querySelector(`[data-tab-kind="${k}"]`)?.dataset.tabTitle || "it";

/**
 * The drop target at (x, y) for panels `kinds` (all moved together):
 *   { type: "tree", target, ghost, label } (see dockTree.dockPanels' targets),
 *   { type: "swap", with, ghost, label } (Alt held, over a panel),
 *   or null (float there).
 * `prev` is the last target, for steadiness.
 */
export function treeTargetAt(kinds, x, y, { alt = false, prev = null } = {}) {
  const at = document.elementsFromPoint?.(x, y) || [];
  // A floating card (not one being moved): a tab in it.
  for (const el of at) {
    const card = el.closest?.("[data-float-group]");
    if (!card) continue;
    const id = card.dataset.floatGroup;
    const mine = (card.dataset.floatKinds || "").split(",").every((k) => kinds.includes(k));
    if (mine) break;
    return { type: "tree", target: { group: id, zone: "center" }, ghost: rectOf(card.getBoundingClientRect()), label: "a tab in that card" };
  }
  const rootEl = document.querySelector("[data-dock-root]");
  if (!rootEl) return null;
  const root = rootEl.getBoundingClientRect();
  if (x < root.left || x > root.right || y < root.top || y > root.bottom) return null;
  // A tab bar: a tab there, where the caret shows.
  const bar = at.map((el) => el.closest?.("[data-tabbar]")).find(Boolean);
  if (bar && rootEl.contains(bar)) {
    const id = bar.dataset.tabbar;
    const tabs = [...bar.querySelectorAll("[data-tab-kind]")].filter((t) => !kinds.includes(t.dataset.tabKind));
    let index = tabs.length;
    let caret = tabs.length ? tabs[tabs.length - 1].getBoundingClientRect().right : bar.getBoundingClientRect().left + 6;
    for (let i = 0; i < tabs.length; i++) {
      const r = tabs[i].getBoundingClientRect();
      if (x < r.left + r.width / 2) { index = i; caret = r.left; break; }
    }
    const b = bar.getBoundingClientRect();
    const body = document.querySelector(`[data-body="${id}"]`)?.getBoundingClientRect() || b;
    if (alt && tabs.length) {
      const hit = tabs.find((t) => { const r = t.getBoundingClientRect(); return x >= r.left && x <= r.right; }) || tabs[Math.min(index, tabs.length - 1)];
      return { type: "swap", with: hit.dataset.tabKind, ghost: rectOf(hit.getBoundingClientRect()), label: `swap with ${hit.dataset.tabTitle}` };
    }
    return {
      type: "tree", target: { group: id, zone: "center", index }, ghost: rectOf(body),
      caret: { left: caret - 1, top: b.top + 4, width: 3, height: b.height - 8 }, label: "a tab here",
    };
  }
  // Along the edge of the whole layout: that full side.
  const dEdge = { left: x - root.left, right: root.right - x, top: y - root.top, bottom: root.bottom - y };
  const near = Object.keys(dEdge).reduce((a, b) => (dEdge[b] < dEdge[a] ? b : a));
  if (dEdge[near] <= ROOT_BAND && !(prev?.target?.group && dEdge[near] > ROOT_BAND / 2)) {
    const s = near === "left" || near === "right" ? Math.min(root.width * 0.25, 320) : Math.min(root.height * 0.25, 260);
    const ghost = near === "left" ? { left: root.left, top: root.top, width: s, height: root.height }
      : near === "right" ? { left: root.right - s, top: root.top, width: s, height: root.height }
      : near === "top" ? { left: root.left, top: root.top, width: root.width, height: s }
      : { left: root.left, top: root.bottom - s, width: root.width, height: s };
    return { type: "tree", target: { root: near }, ghost, label: near === "left" || near === "right" ? `full height, ${near}` : `full width, ${near}` };
  }
  // A tile's body, or the viewer: its middle (a tab) or a side (split it).
  const bodyEl = at.map((el) => el.closest?.("[data-body]")).find((el) => el && rootEl.contains(el));
  if (!bodyEl) return null;
  const id = bodyEl.dataset.body;
  const viewer = id === "viewer";
  const tile = (viewer ? bodyEl : bodyEl.closest("[data-group-frame]") || bodyEl).getBoundingClientRect();
  const own = !viewer && (bodyEl.dataset.bodyKinds || "").split(",").every((k) => kinds.includes(k));
  if (alt && !viewer) {
    const k = bodyEl.dataset.active;
    if (k && !kinds.includes(k)) return { type: "swap", with: k, ghost: rectOf(tile), label: `swap with ${titleOf(k)}` };
  }
  const samePlace = prev?.target && (viewer ? prev.target.viewer : prev.target.group === id);
  const zone = zoneIn(tile, x, y, { center: !viewer, prev: samePlace ? prev.target.zone : null });
  if (own) return { type: "none", ghost: rectOf(tile), label: "where it is" };
  const name = viewer ? "the viewer" : titleOf(bodyEl.dataset.active);
  const target = viewer ? { viewer: true, zone } : { group: id, zone };
  if (zone === "center") return { type: "tree", target, ghost: rectOf(tile), label: `a tab with ${name}`, tab: true };
  const half = zone === "left" ? { left: tile.left, top: tile.top, width: tile.width / 2, height: tile.height }
    : zone === "right" ? { left: tile.left + tile.width / 2, top: tile.top, width: tile.width / 2, height: tile.height }
    : zone === "top" ? { left: tile.left, top: tile.top, width: tile.width, height: tile.height / 2 }
    : { left: tile.left, top: tile.top + tile.height / 2, width: tile.width, height: tile.height / 2 };
  return { type: "tree", target, ghost: half, label: `${EDGE_NAME[zone]} of ${name}` };
}

/** The toolbar's targets: an edge of the viewer (it stays with the viewer). */
function toolbarTargetAt(x, y, prev) {
  const v = document.querySelector('[data-body="viewer"]')?.getBoundingClientRect();
  if (!v || x < v.left || x > v.right || y < v.top || y > v.bottom) return { type: "none" };
  const side = zoneIn(v, x, y, { center: false, prev: prev?.side });
  const T = 44;
  const ghost = side === "left" ? { left: v.left, top: v.top, width: T, height: v.height }
    : side === "right" ? { left: v.right - T, top: v.top, width: T, height: v.height }
    : side === "top" ? { left: v.left, top: v.top, width: v.width, height: T }
    : { left: v.left, top: v.bottom - T, width: v.width, height: T };
  return { type: "toolbar", side, ghost, label: side === "top" ? "back above the viewer" : `${side} of the viewer` };
}

/**
 * Dragging panels by a grip, a tab or a tab bar. `extraTarget(x, y)` may claim
 * the pointer first (a section over the sidebar: reorder). `onDrop(target,
 * {x, y})` acts on release. Alt held: swap. Esc cancels. The window listeners
 * are added in the pointerdown itself, so a quick drag can't outrun them.
 */
export function useGripDrag({ title, kind, extraTarget, onDrop, kinds }) {
  const [drag, setDrag] = useState(null); // { x, y, target }
  const latest = useRef({});
  latest.current = { extraTarget, onDrop, kinds: kinds || [kind] };
  const prevTarget = useRef(null);
  // Shift held: float it there, whatever is under the pointer.
  const targetAt = (x, y, alt, shift) => {
    if (shift && kind !== "toolbar") { prevTarget.current = null; return null; }
    const t = latest.current.extraTarget?.(x, y)
      || (kind === "toolbar" ? toolbarTargetAt(x, y, prevTarget.current) : treeTargetAt(latest.current.kinds, x, y, { alt, prev: prevTarget.current }));
    prevTarget.current = t;
    return t;
  };
  const stop = useRef(null);
  useEffect(() => () => stop.current?.(), []);
  const onGripDown = (e) => {
    if (e.button !== 0 || getPref("panelsLocked")) return;
    e.preventDefault();
    stop.current?.();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    let frame = 0;
    let pending = null;
    prevTarget.current = null;
    const end = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      stop.current = null;
      setDrag(null);
    };
    // One update a frame: the pointer can move several times between paints.
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_SLOP) return;
      moved = true;
      pending = { x: ev.clientX, y: ev.clientY, alt: ev.altKey, shift: ev.shiftKey };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setDrag({ x: pending.x, y: pending.y, target: targetAt(pending.x, pending.y, pending.alt, pending.shift) });
      });
    };
    const up = (ev) => {
      const target = moved ? targetAt(ev.clientX, ev.clientY, ev.altKey, ev.shiftKey) : null;
      end();
      if (!moved) return;
      latest.current.onDrop(target, { x: ev.clientX, y: ev.clientY });
      if (target?.type === "tree" && target.target.zone === "center") dockedAsTab(latest.current.kinds[0]);
    };
    const cancel = () => end();
    const key = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); end(); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    stop.current = end;
  };
  const overlay = drag && createPortal(<DragOverlay drag={drag} title={title} />, document.body);
  return { onGripDown, overlay, dragging: !!drag };
}

export function GripButton({ title, kind, onPointerDown, onDoubleClick, hint, className = "h-7 w-7" }) {
  return (
    <button type="button" className={`icon-btn panel-grip flex-shrink-0 ${className}`} onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      aria-label={`Move ${title}. Drag it beside or onto a tile to dock it, anywhere else to float it`}
      title={hint ? `Move ${title} (${hint})` : `Move ${title}`} data-testid={`panel-grip-${kind}`}>
      <GripVertical size={14} />
    </button>
  );
}

/**
 * The toolbar, the readout and the layer inspector. `children({ grip,
 * floating, docked, home })` renders the panel: `grip` is the drag handle to
 * place in its header (null when it can't move or is docked: its tab drags
 * it), `docked` says it is in the tree ("tree"/"float") or, for the toolbar,
 * which side of the viewer it is on.
 */
export function Movable({ kind, title, size, children }) {
  const api = useContext(DockApi);
  const { allowed, placement, dispatch } = usePlacement(kind, ALLOW_PREF[kind]);
  const isToolbar = kind === "toolbar";
  const away = placement.dock !== "home";
  const slot = useDockSlot(kind, !isToolbar && away);
  const laneSlot = useSlotEl(api, isToolbar && away ? `toolbar@${placement.dock}` : null);
  const setMeta = api?.setMeta;
  useEffect(() => { setMeta?.(kind, { title, icon: PANEL_ICON[kind] }); }, [setMeta, kind, title]);
  const { onGripDown, overlay } = useGripDrag({ title, kind, onDrop: (target, p) => dropPanel(dispatch, target, p, size) });
  if (api && allowed && !isToolbar) api.grips.current[kind] = onGripDown;
  const onGripDouble = (e) => {
    if (away) { dispatch({ type: "home" }); return; }
    if (isToolbar) return;
    const w = size?.w || 340;
    const h = size?.h || 360;
    const pos = floatAt({ x: e.clientX, y: e.clientY }, { w, h });
    dispatch({ type: "float", x: pos.x, y: pos.y, w, h });
  };
  const grip = allowed ? (
    <GripButton title={title} kind={kind} onPointerDown={onGripDown} onDoubleClick={onGripDouble}
      hint={away ? "double-click to put it back" : isToolbar ? "drag to a side of the viewer" : "double-click to float it"} />
  ) : null;
  const home = allowed && away ? (
    <button type="button" className="icon-btn h-7 w-7 flex-shrink-0" onClick={() => dispatch({ type: "home" })}
      aria-label={`Put ${title} back`} title="Put back where it was" data-testid={`dock-back-${kind}`}>
      <Undo2 size={14} />
    </button>
  ) : null;
  if (isToolbar && away) {
    return (
      <>
        {laneSlot && createPortal(children({ grip, floating: false, docked: placement.dock, home }), laneSlot)}
        {overlay}
      </>
    );
  }
  if (away) {
    return (
      <>
        {slot && createPortal(
          <div data-movable={kind} data-docked={placement.dock} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto thin-scroll">
            {children({ grip: null, floating: false, docked: placement.dock, home: null })}
          </div>, slot)}
        {overlay}
      </>
    );
  }
  return (
    <>
      <div data-movable={kind} className="contents">{children({ grip, floating: false })}</div>
      {overlay}
    </>
  );
}

/** A sidebar section's content while docked: its tab is its header (name,
 *  drag, put back); in a tile wide enough its blocks flow into columns. */
export function DockedFrame({ kind, title, icon: Icon, onGripDown, children }) {
  const api = useContext(DockApi);
  if (api) api.grips.current[kind] = onGripDown;
  const setMeta = api?.setMeta;
  useEffect(() => { setMeta?.(kind, { title, icon: Icon }); }, [setMeta, kind, title, Icon]);
  return (
    <div className="dock-body min-h-0 flex-1 overflow-y-auto thin-scroll" data-testid={`docked-${kind}`}>
      <div className="dock-flow">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tree on screen

/**
 * The space beside the sidebar: the layout tree, the viewer one tile of it.
 * `viewer` is rendered once and never remounted, wherever its tile goes;
 * docked panels' slots likewise (one stable layer, each slot laid over its
 * tile's body). Floating groups are cards over the window.
 */
export function DockTree({ className, viewer }) {
  const ctx = useContext(DockContext);
  const rootRef = useRef(null);
  const [size, setSize] = useState(null);
  const [live, setLive] = useState(null); // { path, sizes } while a sash is dragged
  const tree = ctx?.tree || emptyLayout();
  // What shows: panels whose content isn't there (no layers for the
  // inspector, the readout turned off) leave the tree for now; their place is
  // kept.
  const shown = useMemo(() => {
    const absent = groupsIn(tree).flatMap((g) => g.group.panels).filter((k) => !ctx?.present[k]);
    return absent.length ? removePanels(tree, absent) : tree;
  }, [tree, ctx?.present]);
  const drawn = useMemo(() => (live ? setSizes(shown, live.path, live.sizes) : shown), [shown, live]);
  // The space there is (the layout is computed from it, not measured after).
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const read = () => setSize((s) => (s && s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    read();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const layout = useMemo(() => (size ? layoutTree(drawn.root, size.w, size.h) : { tiles: [], sashes: [] }), [drawn, size]);
  const groupsById = useMemo(() => Object.fromEntries(groupsIn(drawn).filter((g) => !g.float).map((g) => [g.group.id, g.group])), [drawn]);
  const viewerTile = layout.tiles.find((t) => t.type === "viewer");

  // Ctrl+Alt+arrow: collapse every tile on that side of the viewer (or open
  // them again when they all are).
  useEffect(() => {
    const on = (e) => {
      const edge = e.detail;
      const v = viewerTile;
      if (!v) return;
      const side = layout.tiles.filter((t) => t.type === "group").filter((t) => {
        const cx = t.x + t.w / 2;
        const cy = t.y + t.h / 2;
        return edge === "left" ? cx < v.x : edge === "right" ? cx > v.x + v.w : edge === "top" ? cy < v.y : cy > v.y + v.h;
      });
      if (!side.length) return;
      const open = side.some((t) => !t.collapsed);
      writeTree((t) => side.reduce((acc, s) => setCollapsed(acc, s.id, open), t));
    };
    window.addEventListener(TOGGLE_EVENT, on);
    return () => window.removeEventListener(TOGGLE_EVENT, on);
  }, [layout, viewerTile]);

  const box = (r) => ({ left: r.x, top: r.y, width: r.w, height: r.h });
  const slots = [];
  for (const t of layout.tiles) {
    const g = t.type === "group" ? groupsById[t.id] : null;
    if (!g) continue;
    for (const k of g.panels) {
      const on = !g.collapsed && g.active === k;
      slots.push({ k, style: box(t.body || { x: t.x, y: t.y, w: 0, h: 0 }), on });
    }
  }
  return (
    <div ref={rootRef} className={`dock-root ${className || ""}`} data-dock-root="" data-testid="dock-root">
      {layout.tiles.map((t) => (t.type === "viewer"
        ? <div key="viewer" className="dock-tile" data-body="viewer" style={box(t)} />
        : (
          <div key={t.id} className="dock-tile" style={box(t)}>
            {groupsById[t.id] && <GroupFrame group={groupsById[t.id]} vertical={t.across === "row"} />}
          </div>
        )))}
      {layout.sashes.map((s) => (
        <Sash key={`${s.path.join(".")}:${s.index}`} sash={s} tree={drawn} setLive={setLive} locked={ctx?.locked} style={box(s)} />
      ))}
      {/* The stable layer: the viewer and every docked panel's slot. */}
      <div className="dock-layer" style={viewerTile ? box(viewerTile) : { inset: 0 }} data-testid="viewer-tile">
        {viewer}
      </div>
      {slots.map(({ k, style, on }) => (
        <PanelSlot key={k} kind={k} style={style} hidden={!on} flash={ctx?.flash?.kind === k ? ctx.flash.n : undefined} />
      ))}
      {groupsIn(shown).filter((g) => g.float).map((g) => <FloatGroup key={g.group.id} id={g.float} group={g.group} />)}
    </div>
  );
}

function PanelSlot({ kind, style, hidden, flash }) {
  const api = useContext(DockApi);
  const ref = useCallback((el) => api?.setSlot(kind, el), [api, kind]);
  return (
    <div ref={ref} data-dock-slot={kind} data-dock-hidden={hidden ? "" : undefined} data-flash={flash}
      aria-hidden={hidden || undefined} className="dock-slot"
      style={hidden ? { ...style, visibility: "hidden", pointerEvents: "none" } : style} />
  );
}

/** The line between two tiles: drag to share their room differently;
 *  double-click to share the whole row (or column) equally. */
function Sash({ sash, tree, setLive, locked, style }) {
  const row = sash.dir === "row";
  const onDown = (e) => {
    if (e.button !== 0 || locked) return;
    const split = nodeAt(tree, sash.path);
    const ca = split.children[sash.index - 1];
    const cb = split.children[sash.index];
    // A collapsed strip keeps its size: nothing to share.
    if ((ca.type === "group" && ca.collapsed) || (cb.type === "group" && cb.collapsed)) return;
    e.preventDefault();
    const start = row ? e.clientX : e.clientY;
    const ma = Math.min(sash.a, minAlong(ca, split.dir));
    const mb = Math.min(sash.b, minAlong(cb, split.dir));
    const pair = split.sizes[sash.index - 1] + split.sizes[sash.index];
    const total = sash.a + sash.b;
    let last = null;
    const move = (ev) => {
      const d = (row ? ev.clientX : ev.clientY) - start;
      const na = Math.min(total - mb, Math.max(ma, sash.a + d));
      const next = split.sizes.slice();
      next[sash.index - 1] = (pair * na) / (total || 1);
      next[sash.index] = pair - next[sash.index - 1];
      last = next;
      setLive({ path: sash.path, sizes: next });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setLive(null);
      if (last) writeTree((t) => setSizes(t, sash.path, last));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div role="separator" aria-orientation={row ? "vertical" : "horizontal"} className={`dock-sash ${row ? "dock-sash-v" : "dock-sash-h"}`}
      style={style} onPointerDown={onDown} onDoubleClick={() => !locked && writeTree((t) => equalize(t, sash.path))}
      title="Drag to resize; double-click to share equally" data-testid={`dock-sash-${sash.path.join(".")}-${sash.index}`} />
  );
}

/** One tile: its tabs (each drags its panel; the empty part of the bar drags
 *  them all), its buttons, and its body (where the stable layer puts the
 *  shown panel). Collapsed, it is a strip of icons. */
function GroupFrame({ group, floating = false, onFloatHeader, vertical = false }) {
  const ctx = useContext(DockContext);
  const kinds = group.panels;
  const meta = ctx?.meta || {};
  const title = (k) => meta[k]?.title || k;
  const groupDrag = useGripDrag({
    title: kinds.map(title).join(" · "), kind: kinds[0], kinds,
    onDrop: (t, p) => {
      if (t?.type === "tree") writeTree((tr) => moveGroup(tr, group.id, t.target));
      else if (!t) {
        const pos = floatAt(p, { w: 340, h: 360 });
        writeTree((tr) => moveGroup(tr, group.id, { float: { x: pos.x, y: pos.y, w: 340, h: 360 } }));
      }
    },
  });
  const onBarDown = (e) => {
    if (e.target.closest("button")) return;
    if (floating) onFloatHeader?.(e); else groupDrag.onGripDown(e);
  };
  const putBackAll = () => writeTree((t) => removePanels(t, kinds));
  const floatIt = () => {
    const r = document.querySelector(`[data-group-frame="${group.id}"]`)?.getBoundingClientRect();
    writeTree((t) => moveGroup(t, group.id, { float: { x: Math.round((r?.left ?? 200) + 24), y: Math.round((r?.top ?? 120) + 24), w: 340, h: 360 } }));
  };
  const collapse = (on) => writeTree((t) => setCollapsed(t, group.id, on));
  if (group.collapsed && !floating) {
    return (
      <div className={`dock-strip ${vertical ? "flex-col" : "flex-row"}`} data-group-frame={group.id} data-tabbar={group.id}
        onPointerDown={onBarDown} data-testid={`dock-group-${group.id}`}>
        {kinds.map((k) => {
          const Icon = meta[k]?.icon || PANEL_ICON[k];
          return (
            <button key={k} type="button" className="dock-strip-btn" title={`${title(k)} (click to open)`} aria-label={`Open ${title(k)}`}
              data-tab-kind={k} data-tab-title={title(k)}
              onPointerDown={(e) => { e.stopPropagation(); ctx?.grips.current[k]?.(e); }}
              onClick={() => { writeTree((t) => setCollapsed(activate(t, k), group.id, false)); }}>
              {Icon ? <Icon size={15} /> : <span className="text-[10px]">{title(k).slice(0, 2)}</span>}
            </button>
          );
        })}
        {groupDrag.overlay}
      </div>
    );
  }
  return (
    <div className="dock-group flex min-h-0 min-w-0 flex-1 flex-col" data-group-frame={group.id} data-testid={`dock-group-${group.id}`}>
      <div role="tablist" className="dock-tabbar" data-tabbar={group.id} onPointerDown={onBarDown}
        title={floating ? "Drag to move the card" : "Drag here to move these panels together"}>
        {kinds.map((k) => {
          const Icon = meta[k]?.icon || PANEL_ICON[k];
          const on = k === group.active;
          return (
            <div key={k} role="tab" aria-selected={on} tabIndex={0} className="dock-tab" data-tab-kind={k} data-tab-title={title(k)}
              onPointerDown={(e) => { if (e.target.closest("button")) return; e.stopPropagation(); ctx?.grips.current[k]?.(e); }}
              onClick={(e) => { if (!e.target.closest("button")) writeTree((t) => activate(t, k)); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); writeTree((t) => activate(t, k)); } }}
              title={`${title(k)} (drag to move it)`} data-testid={`dock-tab-${k}`}>
              {Icon && <Icon size={13} className="flex-shrink-0" />}
              <span className="dock-tab-name">{title(k)}</span>
              <button type="button" className="dock-tab-close" aria-label={`Put ${title(k)} back`} title="Put back"
                onClick={() => writeTree((t) => removePanels(t, [k]))} data-testid={`dock-back-${k}`}>
                <X size={11} />
              </button>
            </div>
          );
        })}
        <span className="flex-1" />
        {!floating && (
          <button type="button" className="dock-bar-btn" onClick={() => collapse(true)} title="Collapse to icons" aria-label="Collapse"
            data-testid={`dock-collapse-${group.id}`}>
            {vertical ? <ChevronsDownUp size={13} style={{ transform: "rotate(90deg)" }} /> : <ChevronsDownUp size={13} />}
          </button>
        )}
        {!floating && (
          <button type="button" className="dock-bar-btn" onClick={floatIt} title="Float these panels" aria-label="Float" data-testid={`dock-float-${group.id}`}>
            <AppWindow size={13} />
          </button>
        )}
        <button type="button" className="dock-bar-btn" onClick={putBackAll} title="Put these panels back" aria-label="Put back"
          data-testid={`dock-home-${group.id}`}>
          <Undo2 size={13} />
        </button>
      </div>
      {floating
        ? <FloatBody group={group} />
        : <div className="dock-group-body" data-body={group.id} data-active={group.active} data-body-kinds={kinds.join(",")} />}
      {groupDrag.overlay}
    </div>
  );
}

// A floating group's body: its panels' slots live in the card itself.
function FloatBody({ group }) {
  const ctx = useContext(DockContext);
  return (
    <div className="relative min-h-0 flex-1" data-body-kinds={group.panels.join(",")}>
      {group.panels.map((k) => (
        <FloatSlot key={k} kind={k} on={k === group.active} flash={ctx?.flash?.kind === k ? ctx.flash.n : undefined} />
      ))}
    </div>
  );
}
function FloatSlot({ kind, on, flash }) {
  const api = useContext(DockApi);
  const ref = useCallback((el) => api?.setSlot(kind, el), [api, kind]);
  return (
    <div ref={ref} data-dock-slot={kind} data-dock-hidden={on ? undefined : ""} data-flash={flash} aria-hidden={!on || undefined}
      className="dock-slot absolute inset-0" style={on ? undefined : { visibility: "hidden", pointerEvents: "none" }} />
  );
}

/** A floating group: a card with the group's tabs; moved by its tab bar,
 *  resized from its edges; dropped on a tile it docks there (all its tabs). */
function FloatGroup({ id, group }) {
  const placement = useContext(DockContext)?.tree.floats.find((f) => f.id === id) || { x: 200, y: 120 };
  const kinds = group.panels;
  const dispatch = (a) => {
    if (a.type === "float") writeTree((t) => moveFloat(t, id, a));
    else if (a.type === "home") writeTree((t) => removePanels(t, kinds));
    else if (a.type === "target") writeTree((t) => moveGroup(t, group.id, a.target));
  };
  return (
    <FloatingCard kind={`group-${group.id}`} group={group.id} kinds={kinds} size={{ w: placement.w ?? 340, h: placement.h ?? 360 }}
      placement={{ x: placement.x, y: placement.y, w: placement.w ?? 340, h: placement.h ?? 360 }} dispatch={dispatch}>
      {(onHeaderDown) => <GroupFrame group={group} floating onFloatHeader={onHeaderDown} />}
    </FloatingCard>
  );
}

/** Where the toolbar goes when docked on `side` (left, right or bottom): its
 *  own lane beside the viewer, inside the viewer's tile. */
export function DockLane({ side }) {
  const api = useContext(DockApi);
  const setSlot = api?.setSlot;
  const ref = useCallback((el) => { setSlot?.(`toolbar@${side}`, el); }, [setSlot, side]);
  return <div ref={ref} className="flex flex-shrink-0 empty:hidden" data-testid={`toolbar-lane-${side}`} />;
}

// ---------------------------------------------------------------------------
// The drag preview: one box, exactly where the panel will go, named.

function DragOverlay({ drag, title }) {
  const t = drag.target;
  const root = document.querySelector("[data-dock-root]")?.getBoundingClientRect();
  const label = t?.label || (t?.type === "reorder" ? "move here" : "float here");
  const hint = t?.type === "tree" || t?.type === "swap" ? "Shift: float · Alt: swap" : null;
  return (
    <>
      {/* The edges of the whole layout: thin bars, brighter when near. */}
      {root && t?.type !== "reorder" && ["left", "right", "top", "bottom"].map((e) => {
        const on = t?.target?.root === e;
        const s = { left: { left: root.left, top: root.top, width: 3, height: root.height },
          right: { left: root.right - 3, top: root.top, width: 3, height: root.height },
          top: { left: root.left, top: root.top, width: root.width, height: 3 },
          bottom: { left: root.left, top: root.bottom - 3, width: root.width, height: 3 } }[e];
        return <div key={e} className="dock-target" data-hot={on ? "" : undefined} style={s} />;
      })}
      {t?.ghost && (
        <div className="dock-ghost" data-tab={t.tab || t.type === "swap" ? "" : undefined} data-none={t.type === "none" ? "" : undefined}
          data-testid="dock-ghost" style={t.ghost}>
          {t.ghost.width > 90 && t.ghost.height > 34 && (
            <span className="dock-ghost-chip">{title}<span className="dock-ghost-where">{label}</span>
              {hint && <span className="dock-ghost-hint">{hint}</span>}</span>
          )}
        </div>
      )}
      {t?.caret && <div className="pointer-events-none fixed z-[92] rounded-full bg-[hsl(var(--crema))]" data-testid="dock-caret" style={t.caret} />}
      {t?.type === "reorder" && (
        <div className="pointer-events-none fixed z-[91] h-[3px] rounded-full bg-foreground/80" data-testid="reorder-line"
          style={{ left: t.left, width: t.width, top: t.lineY - 1 }} />
      )}
      {!t?.ghost && (
        <div className="frosted pointer-events-none fixed z-[91] rounded-md px-2.5 py-1 text-[12px] text-foreground"
          style={{ left: drag.x + 12, top: drag.y + 12 }}>
          {title} · {label}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Floating cards

// What a moving or resizing card catches on: the window (under the title
// bar), the viewer, the sidebar, the tiles and the other cards.
function snapTargets(self) {
  const out = [{ left: 0, top: topEdge(), right: window.innerWidth, bottom: window.innerHeight }];
  const v = document.querySelector('[data-body="viewer"]')?.getBoundingClientRect();
  if (v) out.push(v);
  const side = document.querySelector('[data-testid="sidebar"]')?.getBoundingClientRect();
  if (side && side.width > 0) out.push(side);
  for (const el of document.querySelectorAll("[data-group-frame], [data-floating]")) {
    if (el !== self && !self?.contains(el)) out.push(el.getBoundingClientRect());
  }
  return out;
}

const CARD_EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const EDGE_CLASS = {
  n: "left-2 right-2 -top-1 h-2 cursor-ns-resize", s: "left-2 right-2 -bottom-1 h-2 cursor-ns-resize",
  e: "top-2 bottom-2 -right-1 w-2 cursor-ew-resize", w: "top-2 bottom-2 -left-1 w-2 cursor-ew-resize",
  ne: "-right-1 -top-1 h-3 w-3 cursor-nesw-resize", sw: "-bottom-1 -left-1 h-3 w-3 cursor-nesw-resize",
  nw: "-left-1 -top-1 h-3 w-3 cursor-nwse-resize", se: "-bottom-1 -right-1 h-3 w-3 cursor-nwse-resize",
};

/**
 * A floating card in a fixed layer over the window (z 45: above the app,
 * under dialogs and menus). `children(onHeaderDown)` renders its content and
 * puts the move handler on its header. It moves (snapping to the window, the
 * viewer, tiles and other cards; guides show what it caught), resizes from
 * its edges and corners, and, released over a tile or the layout's edge,
 * docks there as the preview shows. Esc puts it back where it was.
 */
export function FloatingCard({ kind, size, placement, dispatch, group, kinds, children }) {
  const cardRef = useRef(null);
  const fromPlacement = () => ({ x: placement.x, y: placement.y, w: placement.w ?? size?.w, h: placement.h ?? size?.h });
  const [rect, setRect] = useState(fromPlacement);
  const [busy, setBusy] = useState(false);
  const [guides, setGuides] = useState(null);
  const [hot, setHot] = useState(null);
  const [, bump] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setRect(fromPlacement()); }, [placement.x, placement.y, placement.w, placement.h]);
  useEffect(() => {
    const on = () => bump((n) => n + 1);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const box = { w: rect.w || 340, h: rect.h || 360 };
  const shown = busy ? rect : { ...rect, ...clampFloat(rect.x, rect.y, box, windowSize(), topEdge()) };

  const interact = (e, onMove, onUp) => {
    e.preventDefault();
    const before = rect;
    setBusy(true);
    let last = null;
    const move = (ev) => { last = onMove(ev); };
    const finish = (commit) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key, true);
      setBusy(false);
      setGuides(null);
      setHot(null);
      if (commit && last) onUp(last); else setRect(before);
    };
    const up = () => finish(true);
    const key = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); finish(false); } };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key, true);
  };

  const prev = useRef(null);
  const onMoveDown = (e) => {
    if (e.button !== 0 || getPref("panelsLocked") || e.target.closest("button, input, select, textarea, [data-resize]")) return;
    const dx = e.clientX - shown.x;
    const dy = e.clientY - shown.y;
    const x0 = e.clientX;
    const y0 = e.clientY;
    prev.current = null;
    interact(e, (ev) => {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_SLOP) return null;
      const s = snapMove({ x: ev.clientX - dx, y: ev.clientY - dy, w: box.w, h: box.h }, snapTargets(cardRef.current));
      const c = clampFloat(s.x, s.y, box, windowSize(), topEdge());
      setRect((r) => ({ ...r, ...c }));
      setGuides(s.guides);
      // Over a tile or the layout's edge the card would dock: say so. (Not
      // over another card: cards don't merge by moving; drag a tab onto one.)
      const target = treeTargetAt(kinds || [], ev.clientX, ev.clientY, { prev: prev.current });
      const intoCard = target?.type === "tree" && target.target.group && document.querySelector(`[data-float-group="${target.target.group}"]`);
      const t = intoCard ? null : target;
      prev.current = t;
      setHot(t && t.type === "tree" ? { x: ev.clientX, y: ev.clientY, target: t } : null);
      return { ...c, target: t?.type === "tree" ? t : null };
    }, (last) => {
      if (last.target) dispatch({ type: "target", target: last.target.target });
      else dispatch({ type: "float", x: last.x, y: last.y, w: rect.w, h: rect.h });
    });
  };

  const onResizeDown = (edges) => (e) => {
    if (e.button !== 0 || getPref("panelsLocked")) return;
    e.stopPropagation();
    const start = { x: shown.x, y: shown.y, w: box.w, h: box.h };
    const x0 = e.clientX;
    const y0 = e.clientY;
    interact(e, (ev) => {
      const dx = ev.clientX - x0;
      const dy = ev.clientY - y0;
      const raw = { ...start };
      if (edges.includes("e")) raw.w = start.w + dx;
      if (edges.includes("w")) { raw.x = start.x + dx; raw.w = start.w - dx; }
      if (edges.includes("s")) raw.h = start.h + dy;
      if (edges.includes("n")) { raw.y = start.y + dy; raw.h = start.h - dy; }
      const s = snapResize(raw, edges, snapTargets(cardRef.current));
      const next = { x: s.x, y: Math.max(topEdge(), s.y), w: s.w, h: s.h };
      setRect(next);
      setGuides(s.guides);
      return next;
    }, (last) => dispatch({ type: "float", ...last }));
  };

  return (<>
    {hot && createPortal(<DragOverlay drag={hot} title="These panels" />, document.body)}
    {guides && createPortal(
      <>
        {guides.x != null && <div className="snap-guide fixed bottom-0 top-0 z-[92] w-px" style={{ left: guides.x }} />}
        {guides.y != null && <div className="snap-guide fixed left-0 right-0 z-[92] h-px" style={{ top: guides.y }} />}
      </>, document.body)}
    {createPortal(
      <div className="pointer-events-none fixed inset-0 z-[45]" data-testid="floating-layer">
        <div ref={cardRef} data-movable={kind} data-floating="" data-float-group={group || undefined} data-float-kinds={(kinds || []).join(",")}
          data-busy={busy ? "" : undefined} role="group" aria-label="Floating panels"
          className="floating-card frosted pointer-events-auto absolute flex max-h-[calc(100vh-48px)] max-w-[96vw] flex-col overflow-hidden rounded-[10px]"
          style={{ left: shown.x, top: shown.y, width: box.w, height: box.h }} data-testid={`floating-${kind}`}>
          {children(onMoveDown)}
          {CARD_EDGES.map((ed) => (
            <div key={ed} data-resize={ed} className={`absolute ${EDGE_CLASS[ed]}`} onPointerDown={onResizeDown(ed)} />
          ))}
        </div>
      </div>,
      document.body,
    )}
  </>);
}

export default Movable;
