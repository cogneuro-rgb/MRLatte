import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LayoutTemplate, X } from "lucide-react";
import { getPref, usePreference, writePref } from "@/lib/preferences";
import { fromSides, treeOf } from "@/lib/dockTree";

// Named panel layouts (owner, 27 Nov): save where every panel is now under a
// name, and switch between them. Separate from presets, which carry the
// viewer's settings; a named layout is only where the panels are.

const MAX_LAYOUTS = 30;
const MAX_NAME = 40;
const presetNow = () => getPref("activePreset") || "default";

/** Save this preset's layout as `name` (replacing one of that name). */
export function saveLayout(name) {
  const n = String(name || "").trim().slice(0, MAX_NAME);
  if (!n) return false;
  const saved = { ...(getPref("savedLayouts") || {}) };
  if (!(n in saved) && Object.keys(saved).length >= MAX_LAYOUTS) return false;
  saved[n] = treeOf(getPref("panelLayouts"), presetNow());
  writePref("savedLayouts", saved);
  return true;
}

/** Put the panels where the layout named `name` has them. */
export function applyLayout(name) {
  const layout = (getPref("savedLayouts") || {})[name];
  if (!layout) return;
  writePref("movablePanels", true);
  // (One saved before 27 Nov is a side-based layout: read as a tree.)
  writePref("panelLayouts", { ...(getPref("panelLayouts") || {}), [presetNow()]: fromSides(layout) });
}

export function deleteLayout(name) {
  const { [name]: _gone, ...rest } = getPref("savedLayouts") || {};
  writePref("savedLayouts", rest);
}

/** The sidebar's layouts button: the saved layouts, and saving this one. */
export function DockLayoutsMenu() {
  const [saved] = usePreference("savedLayouts");
  const [at, setAt] = useState(null);
  const [name, setName] = useState("");
  const btn = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!at) return undefined;
    const down = (e) => { if (!menu.current?.contains(e.target) && !btn.current?.contains(e.target)) setAt(null); };
    const key = (e) => { if (e.key === "Escape") setAt(null); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", key); };
  }, [at]);
  const names = Object.keys(saved || {}).sort((a, b) => a.localeCompare(b));
  const open = () => {
    const r = btn.current.getBoundingClientRect();
    setAt({ left: Math.min(r.left, window.innerWidth - 270), top: r.bottom + 4 });
  };
  const save = () => { if (saveLayout(name)) setName(""); };
  return (
    <>
      <button ref={btn} type="button" className="icon-btn h-7 w-7 flex-shrink-0" onClick={() => (at ? setAt(null) : open())}
        aria-label="Panel layouts" aria-expanded={!!at} title="Panel layouts: save this one, switch to another" data-testid="dock-layouts">
        <LayoutTemplate size={15} />
      </button>
      {at && createPortal(
        <div ref={menu} role="menu" className="dock-menu frosted" style={{ ...at, minWidth: 260 }} data-testid="dock-layouts-menu">
          <div className="cap px-2 pb-1 pt-1.5 text-subtle">Panel layouts</div>
          {!names.length && <div className="px-2 pb-1.5 text-[12px] text-subtle">None saved yet.</div>}
          {names.map((n) => (
            <div key={n} className="flex items-center">
              <button type="button" role="menuitem" className="dock-menu-item min-w-0 flex-1 truncate" title={`Put the panels where "${n}" has them`}
                onClick={() => { applyLayout(n); setAt(null); }} data-testid={`dock-layout-${n}`}>{n}</button>
              <button type="button" className="icon-btn h-6 w-6 flex-shrink-0" aria-label={`Delete the layout ${n}`} title="Delete"
                onClick={() => deleteLayout(n)}><X size={12} /></button>
            </div>
          ))}
          <form className="mt-1 flex gap-1 border-t border-border px-1 pt-1.5" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME} placeholder="Save this layout as…"
              aria-label="Name for this layout" className="h-7 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-[12.5px]"
              data-testid="dock-layout-name" />
            <button type="submit" className="h-7 rounded-md border border-border px-2 text-[12px] hover:bg-panel-hover" disabled={!name.trim()}
              data-testid="dock-layout-save">Save</button>
          </form>
        </div>, document.body)}
    </>
  );
}
