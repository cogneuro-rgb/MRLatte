// One place to turn a failed call to the analysis service into a message a
// clinician can act on. Every lib/ client used to copy the same eight lines
// ("HTTP 500", or the body's `detail`), which showed "[object Object]" for
// FastAPI's validation errors (their `detail` is a list) and a bare
// "Failed to fetch" when the service wasn't running.

// What to tell the user when the service gives no reason of its own.
const BY_STATUS = {
  400: "The analysis service couldn't use that input. Check it and try again.",
  404: "That item is no longer available. It may have been removed or expired; run it again.",
  409: "That's already in progress or conflicts with something running. Wait for it to finish, then try again.",
  413: "That file is too large to upload.",
  422: "Some input is missing or invalid. Check the fields and try again.",
  500: "The analysis service hit an unexpected error. Try again; if it keeps happening, restart MRLatte.",
  503: "This feature isn't available right now. Check that its module is installed in the Module store.",
  504: "That took too long and was stopped. Try again, or with a smaller input.",
};

export const OFFLINE_MESSAGE =
  "Can't reach MRLatte's analysis service. Restart MRLatte and try again.";

/** Readable text for a FastAPI `detail` (a string, or a list of validation
 *  errors), falling back to a plain sentence for the status. */
export function errorText(detail, status) {
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (Array.isArray(detail) && detail.length) {
    const fields = detail
      .map((d) => (Array.isArray(d?.loc) ? d.loc.filter((p) => p !== "body" && p !== "query").join(".") : ""))
      .filter(Boolean);
    const unique = [...new Set(fields)];
    if (unique.length) return `Missing or invalid input: ${unique.join(", ")}. Check the fields and try again.`;
  }
  if (detail && typeof detail === "object" && typeof detail.message === "string") return detail.message;
  const plain = BY_STATUS[status]
    || (status >= 500 ? BY_STATUS[500] : "The analysis service refused that request.");
  return status ? `${plain} (HTTP ${status})` : plain;
}

export class ApiError extends Error {
  constructor(message, status, detail) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

/** An ApiError for a non-ok Response, reading its JSON `detail`/`error`. */
export async function responseError(r) {
  let body = null;
  try { body = await r.json(); } catch { /* not JSON: use the status */ }
  const detail = body?.detail ?? body?.error;
  return new ApiError(errorText(detail, r.status), r.status, detail);
}

/** fetch(), with a network failure ("Failed to fetch") reported plainly.
 *  Aborts are passed through untouched so callers can tell them apart. */
export async function apiFetch(url, options) {
  try {
    return await fetch(url, options);
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError(OFFLINE_MESSAGE, 0, e?.message);
  }
}

/** Throws the ApiError for a non-ok Response; returns it otherwise. */
export async function ensureOk(r) {
  if (!r.ok) throw await responseError(r);
  return r;
}

/** fetch + ok check + JSON body: the shape almost every client call has. */
export async function apiJson(url, options) {
  return (await ensureOk(await apiFetch(url, options))).json();
}
