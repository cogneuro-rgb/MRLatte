// The backend's origin. Empty means same origin: the packaged app, or the CRA
// dev server's proxy (craco.config.js points it at REACT_APP_BACKEND_URL).
export const apiBase = process.env.REACT_APP_BACKEND_URL || "";
