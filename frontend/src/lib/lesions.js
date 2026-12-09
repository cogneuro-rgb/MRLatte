// The in-memory drawing as a lesion File, for the analyses that take one.

/**
 * Wrap the current in-memory NiiVue drawing (scratch lesion) as a File without
 * saving it to disk first — so analyses (tract dissection, DaLn mapper, volume)
 * can consume a freshly drawn/edited lesion directly. Returns null if nothing
 * is drawn.
 * @param {object} viewerRef  ref to NiivueViewer imperative handle
 * @param {string} [name]     filename (defaults to "current_drawing.nii.gz")
 * @returns {Promise<File|null>}
 */
export async function currentDrawingAsFile(viewerRef, name = "current_drawing.nii.gz") {
  // getDrawingBytes() returns a non-empty NIfTI even for an all-zero bitmap,
  // so a byte-length check never actually detects an empty drawing — ask the
  // viewer directly instead (item 60). Callers are expected to toast on a
  // null return so the user sees why nothing happened.
  if (viewerRef?.current?.isDrawingEmpty?.()) return null;
  const bytes = await viewerRef?.current?.getDrawingBytes?.();
  if (!bytes || !bytes.length) return null;
  return new File([bytes], name, { type: "application/gzip" });
}
