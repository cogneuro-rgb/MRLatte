import { useSyncExternalStore } from "react";
import { SECTION_IDS } from "@/lib/sections";

// App preferences kept in this browser/profile. The look of the app
// (System / Light / Dark) is not here: it lives in hooks/use-theme.js because
// the desktop shell has to know it before the first window.
const STORAGE_KEY = "mrlatte-prefs";

// Each preference with its default. Only keys listed here are ever read or
// written, and a stored value of the wrong type falls back to the default.
export const DEFAULT_PREFS = {
  // Leave sections that need a module out of the sidebar and the rail,
  // instead of showing them greyed out with an Install prompt.
  hideUnavailableSections: false,
  // What the viewer looks like when MRLatte opens; the toolbar still changes
  // each of them for the session. A workspace that saved its own view wins.
  startRadiological: true,
  startLayout: "multiplanar",
  startWhiteBackground: false,
  startCrosshair: true,
  crosshairColor: "white",
  crosshairWidth: 1,
  // The drawing's background quality check: after each stroke with lqtpy
  // 0.8.0+, otherwise after a pause in drawing.
  idleQc: true,
  idleQcSeconds: 30,
  // While drawing: the drawing's volume, slices and side, on the viewer
  // (lib/drawingStats.js).
  liveLesionStats: true,
  // The brief effects over the viewer (lib/viewer/effects.js); what the coming
  // performance mode will switch off. Reduce Motion in the OS switches them off too.
  visualEffects: true,
  // How much of the app shows, blurred, through menus, dialogs and floating
  // panels (0 = solid); hooks/useWindowLook.js.
  transparency: 50,
  // Off: transparency, frosted menus and the visual effects, all at once.
  performanceMode: false,
  // A system notification when a long job ends while MRLatte isn't in front.
  jobNotifications: true,
  // Ask GitHub at start-up whether a newer release exists, and only say so
  // (public/updateCheck.js). Off by default: MRLatte makes no network
  // request on its own unless asked. updateSeen: the version last announced.
  updateCheck: false,
  updateSeen: "",
  // Draw the 3D view at a lower resolution while it is being rotated (as
  // Blender does). Its own setting; Performance mode turns it on too.
  lowResWhileRotating: false,
  // A layer's settings in a panel on the right (lib/inspector.js); the sidebar
  // keeps one line per layer. On by default for now (owner decides after use).
  inspectorPanel: true,
  // The crosshair readout: "chip" (a frosted chip in the viewer's bottom-left
  // corner) or "beside" (a small tag next to the crosshair on the active 2D tile).
  readout: "chip",
  // Preferences ▸ Panels. Movable panels (a grip to dock or float a panel),
  // with its own switch per kind; off by default. (The task toolbar that was
  // here was dropped after the feel test, 25 Nov.)
  movablePanels: false,
  movableInspector: true,
  movableToolbar: true,
  movableReadout: true,
  movableSections: true,
  // Where the movable panels sit, per preset (lib/panelLayout.js).
  panelLayouts: {},
  // Nothing moves while this is on (Ctrl+Alt+L, the sidebar's lock).
  panelsLocked: false,
  // Named panel layouts the user saved: { name: one preset's layout }.
  savedLayouts: {},
  // The toolbar docked left or right: icons only (false) or with names.
  toolbarExpanded: false,
  // Text size of the whole interface, in % (the desktop app's page zoom), and
  // spacing: "comfortable" (as designed) or "compact" (tighter rows).
  uiScale: 100,
  density: "comfortable",
  // Screenshots: saved straight to Pictures/MRLatte (false) or a save dialog.
  screenshotAsk: false,
  // Shift+S, a screenshot with choices (ScreenshotOptionsDialog): the
  // crosshair in it or not, and its colour ("" = as in the viewer), the
  // caption bar, and the crosshair's MNI coordinates in that caption.
  screenshotCrosshair: true,
  screenshotCrosshairColor: "",
  screenshotCaption: true,
  screenshotCoords: false,
  // Preferences ▸ Sidebar (lib/sections.js ids): a custom order ([] = the
  // default order, with its group headings) and the sections left out.
  sectionOrder: [],
  hiddenSections: [],
  // The buttons in the sidebar's top row (owner, 10 Nov), from HEADER_BUTTON_IDS.
  // Defaults from the feel test (25 Nov). Collapse sidebar is no longer one of
  // them: it is always there, at the row's end.
  headerButtons: ["modules", "sections", "theme", "focus", "preferences"],
  // Presets (lib/presets.js): the one in use, edited built-ins, your own.
  activePreset: "",
  presetEdits: {},
  customPresets: [],
  // First run (FirstRun.jsx): the questionnaire done or skipped, and the
  // version whose What's New was last shown.
  firstRunDone: false,
  whatsNewVersion: "",
};

// String preferences take one of these; number preferences an integer in range.
// The same values the toolbar offers (Dashboard SLICE_MODES, the crosshair panel).
export const PREF_CHOICES = {
  startLayout: ["multiplanar", "render", "axial", "coronal", "sagittal", "mosaic"],
  crosshairColor: ["white", "red", "yellow", "cyan", "green"],
  screenshotCrosshairColor: ["", "white", "red", "yellow", "cyan", "green"],
  density: ["comfortable", "compact"],
  readout: ["chip", "beside"],
};
// The sidebar header's buttons, in the order they show (Dashboard draws them):
// the module store, collapse/expand all sections, light/dark mode, the command
// palette, screenshot, focus mode, keyboard shortcuts and Preferences. (Collapse
// the sidebar is always there.)
export const HEADER_BUTTON_IDS = ["modules", "sections", "theme", "search", "screenshot", "focus", "shortcuts", "preferences"];
// List preferences: arrays of ids from this list.
export const PREF_LISTS = {
  sectionOrder: SECTION_IDS,
  hiddenSections: SECTION_IDS,
  headerButtons: HEADER_BUTTON_IDS,
};
export const PREF_RANGES = {
  crosshairWidth: [1, 5],
  idleQcSeconds: [10, 300],
  transparency: [0, 80],
  uiScale: [80, 150],
};

function valid(key, value) {
  if (!(key in DEFAULT_PREFS) || typeof value !== typeof DEFAULT_PREFS[key]) return false;
  if (PREF_LISTS[key]) return Array.isArray(value) && value.every((v) => PREF_LISTS[key].includes(v));
  // Shapes lib/presets.js cleans on read; here only the container is checked.
  if (key === "customPresets") return Array.isArray(value) && value.every((v) => v && typeof v === "object" && !Array.isArray(v));
  if (key === "panelLayouts") return !Array.isArray(value) && value !== null;
  if (key === "savedLayouts") return !Array.isArray(value) && value !== null;
  if (key === "presetEdits") return !Array.isArray(value) && value !== null;
  if (PREF_CHOICES[key]) return PREF_CHOICES[key].includes(value);
  if (PREF_RANGES[key]) {
    const [lo, hi] = PREF_RANGES[key];
    return Number.isInteger(value) && value >= lo && value <= hi;
  }
  return true;
}

const listeners = new Set();
let cache = null;

export function readPrefs() {
  const out = { ...DEFAULT_PREFS };
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    for (const key of Object.keys(DEFAULT_PREFS)) {
      if (valid(key, stored?.[key])) out[key] = stored[key];
    }
  } catch (_e) { /* storage unavailable or corrupt: the defaults */ }
  cache = out;
  return out;
}

export function getPref(key) {
  if (!cache) readPrefs();
  return cache[key];
}

// Store `cache` and tell every listener.
function save() {
  try {
    // Only what differs from the defaults: a default changed in a later
    // version then reaches everyone who never chose otherwise.
    const same = (a, b) => (a && typeof a === "object" ? JSON.stringify(a) === JSON.stringify(b) : a === b);
    const changed = Object.fromEntries(Object.entries(cache).filter(([k, v]) => !same(v, DEFAULT_PREFS[k])));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(changed));
  } catch (_e) { /* storage unavailable: the choice holds for this session */ }
  listeners.forEach((fn) => fn());
}

export function writePref(key, value) {
  if (!valid(key, value)) return;
  cache = { ...readPrefs(), [key]: value };
  save();
}

// What Reset preferences leaves alone (owner, inbox 25 Nov): your own presets,
// and that the questionnaire and What's New were already seen.
export const RESET_KEEPS = ["customPresets", "firstRunDone", "whatsNewVersion"];

/** Every preference back to its default, except `keep`. */
export function resetPrefs(keep = RESET_KEEPS) {
  const now = readPrefs();
  cache = { ...DEFAULT_PREFS, ...Object.fromEntries(keep.map((k) => [k, now[k]])) };
  save();
}

export function subscribePrefs(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** A string derived from one preference (`select(value)`), re-rendering only
 *  when that string changes: a component that needs a small part of a big
 *  preference (the panel layouts) doesn't re-render on every change to it. */
export function usePrefSelector(key, select) {
  const read = () => select(getPref(key));
  return useSyncExternalStore(subscribePrefs, read, read);
}

/** [value, set] for one preference, re-rendering when it changes. */
export function usePreference(key) {
  const read = () => getPref(key);
  const value = useSyncExternalStore(subscribePrefs, read, read);
  return [value, (next) => writePref(key, next)];
}
