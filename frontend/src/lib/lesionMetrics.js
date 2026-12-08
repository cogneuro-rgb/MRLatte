// lqtpy-backed lesion-metrics API client (backend/routers/lesion_metrics.py).
// Pure HTTP layer + the dev-only engine-override switch — no atlas/volume math
// here (that stays in lesionReport.js, which composes this client with the JS
// engine to pick lqtpy vs. JS and fall back visibly). Mirrors the fetch/error
// conventions of lib/summary.js and lib/lesions.js.

import { useEffect, useState } from "react";
import { apiBase } from "@/lib/apiBase";
import { errorText } from "@/lib/http";

/** Carries the HTTP status so callers can tell 503 (engine unavailable) from
 * a 4xx caller error (bad/empty lesion, unknown atlas) from a 5xx environment
 * error — the three have different UI treatments (see lesionReport.js). */
export class LesionMetricsHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "LesionMetricsHttpError";
    this.status = status;
  }
}

async function readErrorDetail(r) {
  let detail;
  try { detail = (await r.json())?.detail; } catch { /* not JSON: use the status */ }
  return errorText(detail, r.status);
}

// --------------------------------------------------------------------------- #
// Capabilities — cached; getCapabilities({ forceRefresh: true }) re-fetches.
// --------------------------------------------------------------------------- #
let _capabilitiesPromise = null;

// lqtpy's own release page for a version (inbox 29 Oct: name the engine with a
// link wherever MRLatte credits it).
export const lqtpyReleaseUrl = (version) => `https://github.com/rohan3412/LQTpy/releases/tag/v${version}`;

/** Drop the cached capabilities: the LQTpy module may just have been installed
 *  or removed (ModuleProvider calls this whenever module state is re-read). */
export function forgetCapabilities() {
  _capabilitiesPromise = null;
}

export function getCapabilities({ forceRefresh = false } = {}) {
  if (forceRefresh || !_capabilitiesPromise) {
    _capabilitiesPromise = (async () => {
      const r = await fetch(`${apiBase}/api/lesion/capabilities`);
      if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
      return r.json();
    })().catch((e) => {
      _capabilitiesPromise = null; // never cache a failed lookup
      throw e;
    });
  }
  return _capabilitiesPromise;
}

// --------------------------------------------------------------------------- #
// Upload — content-addressed, deduplicated client-side by sha256 so an
// unchanged lesion (e.g. re-running Overlap after switching atlases) never
// re-uploads. Per-tab only: the map is module-level, not persisted, so a
// reload re-uploads once, same as the backend's own content-addressing would
// require anyway.
// --------------------------------------------------------------------------- #
const _uploadedByHash = new Map(); // sha256 hex -> lesion_id

async function sha256Hex(blob) {
  const buf = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** @param {File|Blob} fileOrBlob @returns {Promise<string>} lesion_id */
export async function uploadLesion(fileOrBlob) {
  const hash = await sha256Hex(fileOrBlob);
  const cached = _uploadedByHash.get(hash);
  if (cached) return cached;

  const fd = new FormData();
  fd.append("file", fileOrBlob, fileOrBlob.name || "lesion.nii.gz");
  const r = await fetch(`${apiBase}/api/lesion/upload`, { method: "POST", body: fd });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  const body = await r.json();
  _uploadedByHash.set(hash, body.lesion_id);
  return body.lesion_id;
}

// --------------------------------------------------------------------------- #
// Metrics
// --------------------------------------------------------------------------- #

/**
 * @param {{lesionId: string, atlasIds: string[], threshold?: number}} args
 * @returns {Promise<object>} { lesion_stats, atlas_overlap, provenance } —
 *   see backend/lesion_metrics.py::compute_metrics for the exact shape.
 */
export async function fetchMetrics({ lesionId, atlasIds, threshold }) {
  const r = await fetch(`${apiBase}/api/lesion/metrics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lesion_id: lesionId, atlas_ids: atlasIds || [], threshold }),
  });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  return r.json();
}

// --------------------------------------------------------------------------- #
// Quality control — lqtpy.qc.check() flags for a drawn lesion (sparse
// slices, flat/single-slice, hollow outline, tiny specks, outside-brain,
// header problems). See backend/lesion_metrics.py::run_qc for the exact
// shape and status codes (503 when lqtpy is absent OR predates the qc
// module), and lib/lesionQc.js for the fail-open orchestration (upload +
// this call + timeout) that Save/Download and the idle checker both use.
// --------------------------------------------------------------------------- #

/**
 * @param {{lesionId: string, mni?: boolean, threshold?: number, signal?: AbortSignal}} args
 * @returns {Promise<{flags: object[], provenance: object}>}
 *   see backend/lesion_metrics.py::run_qc for the exact shape.
 */
export async function fetchQc({ lesionId, mni = true, threshold, context, tier, signal }) {
  const r = await fetch(`${apiBase}/api/lesion/qc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // `context` / `tier` are understood by lqtpy 0.6.0+ and ignored before it.
    body: JSON.stringify({ lesion_id: lesionId, mni, threshold, context, tier }),
    signal,
  });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  return r.json();
}

/**
 * The voxels lqtpy's own fix would remove for these findings (backend
 * lesion_metrics.py::run_qc_fix). Only removals: specks, strokes, image-edge
 * fragments, voxels far outside the brain.
 * @returns {Promise<{voxels_removed: number, applied: string[], skipped: object[], removed_mask: string}>}
 *   `removed_mask` is a base64 gzipped NIfTI on the uploaded drawing's grid.
 */
export async function fetchQcFix({ lesionId, findingIds, threshold, context, returnFixed }) {
  const r = await fetch(`${apiBase}/api/lesion/qc/fix`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lesion_id: lesionId, finding_ids: findingIds, threshold, context, return_fixed: returnFixed }),
  });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  return r.json();
}

// --------------------------------------------------------------------------- #
// lqtpy 0.8.0 for drawing tools (backend/lesion_metrics.py): fix previews, the
// live check while drawing, comparing two masks. Ask only when
// `hasFeature(caps, ...)` says this lqtpy can; an older one answers 503.
// --------------------------------------------------------------------------- #

/** Whether the installed lqtpy lists a feature ("qc.fix_plan", "qc.session", "compare", ...). */
export const hasFeature = (caps, name) => !!caps?.available && (caps.features || []).includes(name);

const postJson = async (path, body) => {
  const r = await fetch(`${apiBase}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  return r.json();
};

/** Each fix lqtpy can make, with the voxels it would add and remove (base64 NIfTI masks). */
export const fetchFixPlan = ({ lesionId, findingIds, context, mni = true }) =>
  postJson("/api/lesion/qc/fix-plan", { lesion_id: lesionId, finding_ids: findingIds, context, mni });

/** Check the drawing in `file` in its live session `session` (nothing is written on the server). */
export async function fetchLiveQc({ session, file, mni = true, context, tier = "fast", signal }) {
  const form = new FormData();
  form.append("file", file);
  form.append("session", session);
  form.append("mni", String(!!mni));
  if (context) form.append("context", JSON.stringify(context));
  form.append("tier", tier);
  const r = await fetch(`${apiBase}/api/lesion/qc/live`, { method: "POST", body: form, signal });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  return r.json();
}

/** Forget a drawing's live session. Best effort. */
export const closeLiveQc = (session) =>
  fetch(`${apiBase}/api/lesion/qc/live/${encodeURIComponent(session)}`, { method: "DELETE" }).catch(() => {});

/** What changed from mask a to mask b: volume, overlap, centroid shift, regions. */
export const fetchCompare = ({ aLesionId, bLesionId }) =>
  postJson("/api/lesion/compare", { a_lesion_id: aLesionId, b_lesion_id: bLesionId });

// --------------------------------------------------------------------------- #
// Report fragments — lqtpy's embeddable HTML sections (morphometry detail,
// network rollup, streamline disconnection, ...) for parts of the report
// MRLatte doesn't render itself. See backend/lesion_metrics.py::
// build_report_fragments for the engine and lib/lesionReport.js::
// resolveReportFragments for the composition (upload + fetch + fail-soft).
// --------------------------------------------------------------------------- #

/**
 * @param {{lesionId: string, atlasIds?: string[], sections: string[], threshold?: number, theme?: object}} args
 * @returns {Promise<{stylesheet: string, fragments: object, unavailable: object, provenance: object}>}
 *   see backend/lesion_metrics.py::build_report_fragments for the exact shape.
 */
export async function fetchReportFragments({ lesionId, atlasIds = [], sections, threshold, theme }) {
  const r = await fetch(`${apiBase}/api/lesion/report-fragments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lesion_id: lesionId, atlas_ids: atlasIds || [], sections, threshold, theme,
    }),
  });
  if (!r.ok) throw new LesionMetricsHttpError(await readErrorDetail(r), r.status);
  return r.json();
}

// --------------------------------------------------------------------------- #
// Dev-only engine override — lets a developer force the JS engine for
// side-by-side comparison against lqtpy. Hidden in production builds (the
// toggle UI checks isDevBuild(); the override itself is also ignored outside
// dev builds, so a stray localStorage value from a previous dev session can
// never silently change a production build's behaviour). Persisted via
// localStorage under try/catch, same convention as hooks/use-theme.js — but
// NOT cached across reloads for uploaded-lesion hashes (see _uploadedByHash
// above), only for this preference.
// --------------------------------------------------------------------------- #
const DEV_ENGINE_STORAGE_KEY = "mrlatte-lesion-engine-dev";

export function isDevBuild() {
  return process.env.NODE_ENV !== "production";
}

function readDevEngineOverride() {
  try {
    return localStorage.getItem(DEV_ENGINE_STORAGE_KEY) === "js" ? "js" : null;
  } catch {
    return null;
  }
}

let _devEngineOverride = readDevEngineOverride();
const _devEngineListeners = new Set();

/** @returns {"js"|null} */
export function getDevEngineOverride() {
  return isDevBuild() ? _devEngineOverride : null;
}

export function setDevEngineOverride(next) {
  _devEngineOverride = next === "js" ? "js" : null;
  try {
    if (_devEngineOverride) localStorage.setItem(DEV_ENGINE_STORAGE_KEY, "js");
    else localStorage.removeItem(DEV_ENGINE_STORAGE_KEY);
  } catch { /* storage unavailable */ }
  _devEngineListeners.forEach((fn) => fn(_devEngineOverride));
}

/**
 * React hook for the dev-engine toggle. A module-level pub/sub (not just
 * useState) so OverlapPanel (under each lesion, LesionMasksSection's
 * renderLayerExtra) and ReportPanel stay in sync when either one flips the
 * switch — a plain per-component
 * useState would only update the component that changed it.
 */
export function useLesionEngineDevOverride() {
  const [value, setValue] = useState(_devEngineOverride);
  useEffect(() => {
    const fn = (v) => setValue(v);
    _devEngineListeners.add(fn);
    return () => _devEngineListeners.delete(fn);
  }, []);
  return [isDevBuild() ? value : null, setDevEngineOverride];
}
