import { BASE_THICKNESS_MM } from "@/lib/gl/tractShaders";

// ===== mrview-parity tractography renderer: pure UI<->render-state math =====
// No GL, no React. These are
// unit-testable in isolation and are the single place the sidebar's slider
// positions get translated into the values tractRenderer.js reads every frame.

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export const DEFAULT_TRACT_RENDER = {
  // "tubes" is the default for mrview parity: lit pseudotubes, not a 1px
  // line, is the default tract appearance mrview ships. It requires
  // lib/gl/tractBuffers.js — bindTractGeometry draws nothing for any geometry
  // other than 'lines' without the compacted instanced buffer.
  geometry: "tubes",
  // On: shading is what makes a pseudotube read as a tube (and a point as a
  // bead) rather than a flat stroke (inbox 6 Nov: the modes looked alike).
  // Lines ignore it. Was off, for mrview parity.
  lighting: true,
  thicknessUI: 50,         // 0..100 slider position
  // slabEnabled is
  // gone — the slab is always on, so there is no "off" state to
  // default to. slabMM defaults to 5, not 10: with no toggle, this is the
  // value that must preserve the documented optic-radiation behaviour, i.e.
  // the literal `5` NiivueViewer.jsx's Niivue constructor still carries for
  // meshThicknessOn2D (see the comment above that constructor line — 5mm
  // keeps the slab inside the head extent everywhere; a larger default
  // projected the optic radiation's occipital end onto an empty edge slice).
  slabMM: 5,
  displayPct: 100,
};

// UI 0..100  ->  mrview slider -1000..1000  ->  mm.
// mrview: thickness is screen-space and FOV-relative; 0.35 mm at slider 0.
export function sliderToThicknessMM(ui) {
  const mrview = (clamp(ui, 0, 100) - 50) * 20;       // [-1000, 1000]
  return BASE_THICKNESS_MM * Math.exp(2e-3 * mrview); // [0.047, 2.6] mm
}

// Display-fraction percent -> niivue fiberDecimationStride.
export function pctToStride(pct) {
  return clamp(Math.round(100 / clamp(pct, 1, 100)), 1, 100);
}
