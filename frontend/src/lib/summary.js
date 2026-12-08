// One-Click Summary client. Kicks off a backend pipeline (atlas overlap +
// tract dissection + DA-LNM + retinotopy check) whose results the panel turns
// into one report, then exposes status polling and result URLs (the run's
// maps and data files). Mirrors lnm.js / tractDissection.js conventions.

import { apiBase } from "@/lib/apiBase";
import { apiFetch, ensureOk } from "@/lib/http";

/**
 * Start a summary job.
 * @param {File} lesionFile  lesion NIfTI (.nii/.nii.gz)
 * @param {object} payload  { name, stages:{overlap,dissect,retino,lnm},
 *   atlas_ids:[id] }. Atlas overlap is computed
 *   backend-side (lqtpy, in-process) from `atlas_ids` — see
 *   backend/deps.py's _summary_overlap_stage. `overlapModel` is still
 *   accepted for one release as a fallback for when lqtpy is unavailable
 *   server-side (DEPRECATED — see routers/summary.py's summary_run
 *   docstring); don't send it from new code.
 * @returns {Promise<{ job_id: string }>}
 */
export async function runSummary(lesionFile, payload = {}) {
  const fd = new FormData();
  fd.append("file", lesionFile, lesionFile.name);
  fd.append("payload", JSON.stringify(payload));
  const r = await apiFetch(`${apiBase}/api/summary/run`, { method: "POST", body: fd });
  await ensureOk(r);
  return r.json();
}

/**
 * Cancel a running summary job — kills the active worker subprocess and marks
 * the pipeline to stop between stages. Safe to call after the job is already
 * done (returns { ok: true, already_done: true }).
 */
export async function cancelSummary(jobId) {
  const r = await apiFetch(`${apiBase}/api/summary/cancel/${jobId}`, { method: "POST" });
  await ensureOk(r);
  return r.json();
}

/** Poll a job's status. Returns { stage, message, progress, done, error, files? }. */
export async function summaryStatus(jobId) {
  const r = await apiFetch(`${apiBase}/api/summary/status/${jobId}`);
  await ensureOk(r);
  return r.json();
}

export function summaryResultUrl(relPath) {
  // relPath is an absolute API path like /api/summary/result/{id}/images/foo.png
  return `${apiBase}${relPath}`;
}

/**
 * List the downloadable artifacts for a finished summary job (task 0b, the
 * ArtifactPickerDialog contract): { job_id, artifacts: [{ rel, label, kind,
 * bytes, group, default }] }.
 */
export async function summaryArtifacts(jobId) {
  const r = await apiFetch(`${apiBase}/api/summary/artifacts/${jobId}`);
  await ensureOk(r);
  return r.json();
}

/**
 * Build the GET download URL for one or more artifact `rel` paths, one `p`
 * per file. One `p` streams that file directly; two or more come back as a
 * zip. A GET so a plain anchor works — see ArtifactPickerDialog.
 */
export function summaryDownloadUrl(jobId, rels) {
  const params = rels.map((rel) => `p=${encodeURIComponent(rel)}`).join("&");
  return `${apiBase}/api/summary/download/${jobId}?${params}`;
}
