import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FlaskConical } from "lucide-react";
import { DockedFrame, useDockSlot, useGripDrag, usePlacement, dropPanel } from "@/components/Movable";
import { getPref, writePref } from "@/lib/preferences";
import {
  dockPanels, emptyLayout, groupsIn, moveGroup, problems, removePanels, setCollapsed, setSizes, treeOf,
} from "@/lib/dockTree";
import { SECTION_IDS } from "@/lib/sections";

// Dock stress testing (owner, 27 Nov). Throwaway "Test n" panels of different
// heights that dock, tab and float like any section; random layouts built the
// way a person builds them (one drop after another, every kind of drop); and
// a check of what the screen shows. From the command palette ("Dock stress
// test: …") or the console: window.__dockStress.{ set(n), random(seed), check() }.
// Test panels have no home: put back, they are simply gone.

const COUNT_KEY = "mrlatte-dock-test";
const EVENT = "mrlatte-dock-test";
const readCount = () => {
  try { return Math.max(0, Math.min(20, Number(localStorage.getItem(COUNT_KEY)) || 0)); } catch { return 0; }
};
const presetNow = () => getPref("activePreset") || "default";
const writeTree = (t) => writePref("panelLayouts", { ...(getPref("panelLayouts") || {}), [presetNow()]: t });

/** How many test panels there are (0 = none). */
export function setTestPanels(n) {
  try { localStorage.setItem(COUNT_KEY, String(Math.max(0, Math.min(20, Math.round(n) || 0)))); } catch { /* private window */ }
  window.dispatchEvent(new Event(EVENT));
  if (!n) {
    const t = treeOf(getPref("panelLayouts"), presetNow());
    writeTree(removePanels(t, Array.from({ length: 20 }, (_, i) => `test-${i + 1}`)));
  }
}

// A small seeded random (mulberry32), so a failing layout can be replayed.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A layout built from random drops (beside a tile, as a tab, on the
 *  layout's edge, floating, a whole group moved, collapsed, resized) of every
 *  section, the readout and the test panels. Returns the seed. */
export function randomLayout(seed = Date.now()) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const kinds = [...SECTION_IDS, "readout", ...Array.from({ length: readCount() }, (_, i) => `test-${i + 1}`)];
  let t = emptyLayout();
  const steps = 6 + Math.floor(r() * 18);
  for (let i = 0; i < steps; i++) {
    const k = pick(kinds);
    const gs = groupsIn(t);
    const roll = r();
    const zone = pick(["center", "left", "right", "top", "bottom"]);
    if (roll < 0.35 && gs.length) t = dockPanels(t, [k], { group: pick(gs).group.id, zone, index: Math.floor(r() * 3) });
    else if (roll < 0.6) t = dockPanels(t, [k], { viewer: true, zone: zone === "center" ? "right" : zone });
    else if (roll < 0.72) t = dockPanels(t, [k], { root: pick(["left", "right", "top", "bottom"]) });
    else if (roll < 0.8) {
      t = dockPanels(t, [k], { float: { x: Math.round(r() * (window.innerWidth - 300)), y: Math.round(40 + r() * (window.innerHeight - 340)), w: Math.round(200 + r() * 300), h: Math.round(160 + r() * 300) } });
    } else if (roll < 0.86 && gs.length) t = moveGroup(t, pick(gs).group.id, { root: pick(["left", "right", "top", "bottom"]) });
    else if (roll < 0.91 && gs.length) t = setCollapsed(t, pick(gs).group.id, true);
    else if (t.root.type === "split") t = setSizes(t, [], t.root.children.map(() => 0.2 + r()));
  }
  writePref("movablePanels", true);
  writeTree(t);
  return seed;
}

/** What the screen shows, checked: the layout sound; every tile inside the
 *  layout, none overlapping; each tile showing exactly one of its panels, laid
 *  exactly over its body; the viewer there and not crushed. Returns
 *  { problems, viewer, tiles }. */
export function checkDocks() {
  const out = [...problems(treeOf(getPref("panelLayouts"), presetNow()))];
  const rr = document.querySelector("[data-dock-root]")?.getBoundingClientRect();
  const within = (a, b, s = 1) => a.left >= b.left - s && a.top >= b.top - s && a.right <= b.right + s && a.bottom <= b.bottom + s;
  const tiles = [...document.querySelectorAll("[data-dock-root] [data-group-frame], [data-dock-root] [data-body=viewer]")]
    .map((el) => ({ id: el.dataset.groupFrame || "viewer", r: el.getBoundingClientRect() }));
  for (const t of tiles) {
    if (rr && !within(t.r, rr)) out.push(`${t.id} outside the layout`);
    if (t.r.width < 1 || t.r.height < 1) out.push(`${t.id} has no room`);
  }
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      const a = tiles[i].r;
      const b = tiles[j].r;
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
        out.push(`${tiles[i].id} overlaps ${tiles[j].id}`);
      }
    }
  }
  for (const body of document.querySelectorAll("[data-dock-root] [data-body]:not([data-body=viewer])")) {
    const kinds = (body.dataset.bodyKinds || "").split(",");
    const on = kinds.map((k) => document.querySelector(`[data-dock-slot="${k}"]`)).filter((s) => s && !s.hasAttribute("data-dock-hidden"));
    if (on.length !== 1) { out.push(`tile ${body.dataset.body} shows ${on.length} panels`); continue; }
    const a = on[0].getBoundingClientRect();
    const b = body.getBoundingClientRect();
    if (Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1 || Math.abs(a.width - b.width) > 1 || Math.abs(a.height - b.height) > 1) {
      out.push(`tile ${body.dataset.body}: its panel isn't over its body`);
    }
  }
  const v = document.querySelector('[data-testid="viewer-tile"]')?.getBoundingClientRect();
  const vp = document.querySelector("[data-body=viewer]")?.getBoundingClientRect();
  if (v && vp && (Math.abs(v.left - vp.left) > 1 || Math.abs(v.width - vp.width) > 1 || Math.abs(v.height - vp.height) > 1)) out.push("the viewer isn't over its tile");
  return { problems: out, viewer: vp ? { w: Math.round(vp.width), h: Math.round(vp.height) } : null, tiles: tiles.length };
}

if (typeof window !== "undefined") {
  window.__dockStress = { set: setTestPanels, random: randomLayout, check: checkDocks };
}

function TestBody({ i }) {
  const blocks = (i * 3) % 7 + 1;
  return (
    <div className="p-2.5">
      <div className="space-y-2">
        {Array.from({ length: blocks }, (_, j) => (
          <div key={j} className="rounded-md border border-border bg-card px-2.5 py-2 text-[12px] text-muted-foreground"
            style={{ minHeight: 24 + ((i * 13 + j * 29) % 70) }}>
            Test {i} · block {j + 1}
          </div>
        ))}
      </div>
    </div>
  );
}

function TestPanel({ i }) {
  const kind = `test-${i}`;
  const title = `Test ${i}`;
  const move = usePlacement(kind, "movableSections");
  const docked = move.allowed && move.placement.dock !== "home";
  const el = useDockSlot(kind, docked);
  const { onGripDown, overlay } = useGripDrag({ title, kind, onDrop: (t, p) => dropPanel(move.dispatch, t, p) });
  return (
    <>
      {overlay}
      {docked && el && createPortal(
        <DockedFrame kind={kind} title={title} icon={FlaskConical} onGripDown={onGripDown}>
          <TestBody i={i} />
        </DockedFrame>, el)}
    </>
  );
}

/** The test panels there are now (none unless asked for). */
export function DockTestPanels() {
  const [n, setN] = useState(readCount);
  useEffect(() => {
    const on = () => setN(readCount());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return Array.from({ length: n }, (_, i) => <TestPanel key={i} i={i + 1} />);
}
