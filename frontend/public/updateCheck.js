// The update check (Preferences ▸ Notifications, off by default): asks GitHub for
// the public repo's latest release and says whether it is newer than this
// build. It only TELLS: nothing is downloaded or installed (unsigned builds,
// reproducibility and hospital IT rule out an auto-updater, 30 Sep). The
// request carries no scan, path or user detail: a GET with a generic agent.
// Kept apart from electron.js so it can be tested without Electron.

const RELEASES_API = "https://api.github.com/repos/cogneuro-rgb/MRLatte/releases/latest";
const RELEASES_PAGE = "https://github.com/cogneuro-rgb/MRLatte/releases/";

/** "v0.6.1" / "0.6.1" → [0, 6, 1]; null for anything that isn't x.y.z. */
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || "").trim());
  return m ? m.slice(1).map(Number) : null;
}

/** Whether release `tag` is newer than `current` (both x.y.z, v optional). */
function isNewer(tag, current) {
  const a = parseVersion(tag);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** What the renderer is told, from the API's JSON: { latest, url } when a
 *  newer, published release exists, else { latest: null }. The link is only
 *  ever the repo's own releases page. */
function readRelease(json, current) {
  const tag = json && typeof json.tag_name === "string" ? json.tag_name : "";
  if (!json || json.draft || json.prerelease || !isNewer(tag, current)) return { latest: null };
  const url = typeof json.html_url === "string" && json.html_url.startsWith(RELEASES_PAGE) ? json.html_url : RELEASES_PAGE;
  return { latest: tag.replace(/^v/, ""), url };
}

module.exports = { RELEASES_API, RELEASES_PAGE, parseVersion, isNewer, readRelease };
