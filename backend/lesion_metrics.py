"""Shared lesion-metrics engine: lqtpy called in-process, wired to MRLatte's
own atlas registry.

Plain module -- **no FastAPI imports** -- so both routers/lesion_metrics.py
and (later) the One-Click Summary job can call it directly. Mirrors the shape
of worker_common.py: import-time side effects are limited to a defensive
`import lqtpy`, never a crash.

lqtpy is pinned in requirements-frozen.txt to a commit SHA on the published
repo (https://github.com/rohan3412/LQTpy) -- see that file's header. Even so,
every caller in this module must tolerate lqtpy being absent in a dev
environment that hasn't installed it -- `available()` reports that state, and
`compute_metrics` raises `LqtpyUnavailableError` instead of letting an
ImportError/AttributeError leak out of `import server`.
"""
from __future__ import annotations

import logging
import threading
import time
from pathlib import Path

logger = logging.getLogger(__name__)

try:
    import lqtpy
    import lqtpy.datasets as _lqtpy_datasets
    _LQTPY_IMPORT_ERROR = None
except Exception as exc:  # noqa: BLE001 -- absence must not break `import server`
    lqtpy = None
    _lqtpy_datasets = None
    _LQTPY_IMPORT_ERROR = exc
# sys.path when an import of lqtpy last failed (None: not tried since).
_LQTPY_FAILED_FOR = None


def _ensure_lqtpy():
    """lqtpy, importing it now if it wasn't there at startup: the LQTpy module
    can be installed while MRLatte runs, and lands on sys.path then. Nothing
    findable costs one find_spec; a findable lqtpy that fails to import (its
    SciPy missing) is retried only once sys.path has changed, not per request."""
    global lqtpy, _lqtpy_datasets, _LQTPY_IMPORT_ERROR, _LQTPY_FAILED_FOR
    if lqtpy is not None:
        return lqtpy
    import importlib.util
    import sys
    try:
        findable = importlib.util.find_spec("lqtpy") is not None
    except (ImportError, ValueError):
        findable = False
    if not findable or _LQTPY_FAILED_FOR == tuple(sys.path):
        return None
    try:
        import lqtpy as _lqtpy
        import lqtpy.datasets as _datasets
    except Exception as exc:  # noqa: BLE001 -- same rule as at import time
        _LQTPY_IMPORT_ERROR, _LQTPY_FAILED_FOR = exc, tuple(sys.path)
        return None
    lqtpy, _lqtpy_datasets, _LQTPY_IMPORT_ERROR, _LQTPY_FAILED_FOR = _lqtpy, _datasets, None, None
    return lqtpy


class LesionMetricsError(Exception):
    """Base class for errors this module raises directly (not re-raised from
    lqtpy). Carries the HTTP status the router should use."""

    status_code = 500


class LqtpyUnavailableError(LesionMetricsError):
    """lqtpy is not installed in this environment. Maps to HTTP 503."""

    status_code = 503

    def __init__(self, message: str = None):
        super().__init__(message or (
            "LQTpy is not installed. Install the LQTpy module from the module store "
            "(it installs SciPy with it), or in a dev checkout: "
            "python -m pip install -e <path-to-LQTpy-clone> --no-deps "
            f"(import failed with: {_LQTPY_IMPORT_ERROR!r})"
        ))


class UnknownAtlasIdError(LesionMetricsError):
    """An atlas id was requested that is not bridged from MRLatte's atlas
    registry. Maps to HTTP 4xx."""

    status_code = 400


class UnknownSectionError(LesionMetricsError):
    """A report-fragment section id outside lqtpy.report.style.VALID_SECTIONS
    was requested. Maps to HTTP 4xx."""

    status_code = 400


class UnfixableFindingError(LesionMetricsError):
    """A quality-check fix was asked for a finding MRLatte doesn't let lqtpy
    fix automatically (see QC_FIX_IDS). Maps to HTTP 4xx."""

    status_code = 400


class InvalidThemeError(LesionMetricsError):
    """A report-fragments `theme` override held an unknown key or a value
    that doesn't parse as a CSS colour. Maps to HTTP 4xx."""

    status_code = 400


def available() -> bool:
    return _ensure_lqtpy() is not None


def qc_available() -> bool:
    """Whether `lqtpy.qc` (lesion quality-control checks) can be used right
    now. Separate from `available()`: lqtpy releases before 0.5.0 have no
    `qc` module at all, so an install that still carries one of those can
    import lqtpy without being able to run the checks. Never raises."""
    return _ensure_lqtpy() is not None and hasattr(lqtpy, "qc")


def version() -> "str | None":
    return getattr(lqtpy, "__version__", "unknown") if _ensure_lqtpy() is not None else None


def import_error() -> "Exception | None":
    return _LQTPY_IMPORT_ERROR


def features() -> dict:
    """What this lqtpy can do, from `lqtpy.capabilities()` (0.8.0+): `{name:
    True}` for each feature that works in this installation ("qc.advice",
    "qc.fix_plan", "qc.session", "compare", ...). Names are only ever added
    (lqtpy docs/INTEGRATION.md). {} for an older lqtpy or none. Never raises."""
    if _ensure_lqtpy() is None or not callable(getattr(lqtpy, "capabilities", None)):
        return {}
    try:
        return {str(k): True for k, v in (lqtpy.capabilities().get("features") or {}).items() if v}
    except Exception:  # noqa: BLE001 -- a broken probe means "nothing extra"
        return {}


# --------------------------------------------------------------------------- #
# Atlas bridging: MRLatte's atlas_registry -> lqtpy.register_atlas
# --------------------------------------------------------------------------- #
# Overlap numbers must be computed on the SAME atlases the viewer shows, not
# lqtpy's own bundled aal/schaefer/dk (those are a different AAL parcellation
# revision and a different Harvard-Oxford-adjacent set entirely -- registering
# over them would silently answer a different question than "what does the
# viewer's Harvard-Oxford atlas say"). So every eligible MRLatte atlas is
# registered into lqtpy under its OWN MRLatte id (`d["id"]`, not an alias),
# and MRLatte atlas ids are the only ones this module's compute_metrics will
# accept for `atlas_ids`.
#
# Eligible kinds: "parcellation" and "networks" (one discrete label per
# voxel, which is exactly what lqtpy.overlap.region_overlap needs) and
# "tracts" (a single max-probability label volume -- same shape, just tract
# ids instead of parcel ids). "tracts4d" (a per-bundle binary stack) and
# "continuous" (e.g. Benson polar-angle/eccentricity maps) do not fit
# lqtpy's one-label-per-voxel overlap model and are left out.
_BRIDGEABLE_KINDS = frozenset({"parcellation", "networks", "tracts"})

#: id -> (volume_mtime_ns, labels_mtime_ns) for the atlases currently
#: registered into lqtpy. This is the source of truth for "what atlas ids
#: does compute_metrics accept" -- NOT lqtpy.atlases.list_atlases(), which
#: also lists lqtpy's own bundled atlases and (see note below) can hold
#: stale registrations for an atlas MRLatte has since removed.
_bridge_state: "dict[str, tuple]" = {}
#: Atlases seen but not bridged (no labels), by the same signature, so an
#: unchanged registry still returns early without ever offering them.
_bridge_skipped: "dict[str, tuple]" = {}
_bridge_lock = threading.Lock()


def _bridged_ids() -> "list[str]":
    """The bridged ids, read under the lock: sync_atlases clears and refills
    the state, and a request during that would otherwise see it empty."""
    with _bridge_lock:
        return sorted(_bridge_state.keys())


def _atlas_registry():
    import atlas_registry
    return atlas_registry


def _eligible_descriptors():
    atlas_registry = _atlas_registry()
    out = []
    for d in atlas_registry.list_atlases(include_hidden=True):
        if d.get("kind") not in _BRIDGEABLE_KINDS:
            continue
        if not d.get("installed") or not d.get("hasLabels"):
            continue
        out.append(d)
    return out


def _descriptor_for(atlas_id: str) -> "dict | None":
    """The eligible MRLatte atlas descriptor for `atlas_id`, or None. Used by
    the report-fragments engine to resolve a display name / labels for a
    bridged atlas without re-walking the registry inline."""
    for d in _eligible_descriptors():
        if d["id"] == atlas_id:
            return d
    return None


def _mtime_ns(path) -> int:
    try:
        return Path(path).stat().st_mtime_ns
    except OSError:
        return -1


def _label_dict_for(d: dict) -> dict:
    """{value: (RegionName, Group)} for one MRLatte atlas descriptor, built
    from its labels.json via the same atlas_labels reader every other MRLatte
    consumer uses. `Group` mirrors lqtpy's own AAL hemi() convention (falls
    back to the region's own `hemi` field, else "")."""
    import atlas_labels
    regions = atlas_labels.read_labels_or_empty(d["labelsPath"])
    return {
        int(r["value"]): (str(r["name"]), str(r.get("hemi") or ""))
        for r in regions
    }


def sync_atlases(force: bool = False) -> None:
    """Re-register every eligible MRLatte atlas into lqtpy if the registry
    changed since the last sync. Cheap: the signature is just an mtime pair
    per atlas, no data is read unless something actually changed.

    Atlas REMOVAL is a known, documented gap: lqtpy.atlases has no
    unregister call, so an atlas deleted from MRLatte stays cached inside
    lqtpy (harmless -- it just never gets rebuilt again). `_bridge_state`
    tracks only what MRLatte *currently* has, which is what `bridged_atlas_ids()`
    reports and what `compute_metrics` validates `atlas_ids` against, so a
    removed atlas is never offered or accepted even though lqtpy's own cache
    still holds it.
    """
    if _ensure_lqtpy() is None:
        return
    descriptors = _eligible_descriptors()
    signature = {
        d["id"]: (_mtime_ns(d["volumePath"]), _mtime_ns(d["labelsPath"]))
        for d in descriptors
    }
    with _bridge_lock:
        if not force and signature == {**_bridge_state, **_bridge_skipped}:
            return
        bridged, skipped = {}, {}
        for d in descriptors:
            key = d["id"]
            if not force and _bridge_state.get(key) == signature[key]:
                bridged[key] = signature[key]
                continue
            if not force and _bridge_skipped.get(key) == signature[key]:
                skipped[key] = signature[key]
                continue
            labels = _label_dict_for(d)
            if not labels:
                # Not registered with lqtpy, so it must not be offered either.
                skipped[key] = signature[key]
                continue
            lqtpy.register_atlas(key, d["name"], d["volumePath"], labels,
                                  overwrite=True)
            bridged[key] = signature[key]
        _bridge_state.clear()
        _bridge_state.update(bridged)
        _bridge_skipped.clear()
        _bridge_skipped.update(skipped)


def bridged_atlas_ids() -> "list[str]":
    """MRLatte atlas ids currently valid for `compute_metrics`' `atlas_ids`."""
    if _ensure_lqtpy() is None:
        return []
    sync_atlases()
    return _bridged_ids()


def preload(timeout_s: float = None) -> dict:
    """Best-effort startup warmup: bridge every eligible atlas and build its
    lqtpy label cache up front. Fail-soft on every axis -- lqtpy absent, an
    individual atlas failing to load, or the whole pass erroring out all
    leave the server startable; only the timing is reported.

    Not a hard timeout (`preload`/`register_atlas` have no cancellation
    hook) -- callers that need a startup deadline should run this via
    asyncio.wait_for from the lifespan, same as any other blocking call.
    """
    t0 = time.monotonic()
    result = {"available": _ensure_lqtpy() is not None, "atlas_ids": [], "duration_s": 0.0,
              "error": None}
    if _ensure_lqtpy() is None:
        result["duration_s"] = round(time.monotonic() - t0, 4)
        return result
    try:
        sync_atlases(force=True)
        ids = _bridged_ids()
        lqtpy.preload(keys=ids)
        result["atlas_ids"] = ids
    except Exception as exc:  # noqa: BLE001 -- startup must never fail on this
        logger.warning("lesion_metrics preload failed (continuing): %s", exc)
        result["error"] = str(exc)
    result["duration_s"] = round(time.monotonic() - t0, 4)
    return result


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #
DEFAULT_THRESHOLD = 0.5


def compute_metrics(lesion_path, atlas_ids, threshold: float = DEFAULT_THRESHOLD) -> dict:
    """Lesion morphometry + per-atlas overlap for one lesion, computed by
    lqtpy on MRLatte's own bridged atlases.

    Raises `LqtpyUnavailableError` (lqtpy absent), `UnknownAtlasIdError` (an
    id not bridged from the atlas registry), or lets lqtpy's own typed
    errors (`lqtpy.errors.InvalidLesionError`/`GeometryError` for bad input,
    `DataUnavailableError`/`MissingDependencyError` for environment
    problems) propagate -- the router maps all of these to HTTP status
    codes; see routers/lesion_metrics.py.
    """
    if _ensure_lqtpy() is None:
        raise LqtpyUnavailableError()

    sync_atlases()
    wanted = list(atlas_ids or [])
    available_ids = set(_bridged_ids())
    unknown = [a for a in wanted if a not in available_ids]
    if unknown:
        raise UnknownAtlasIdError(
            f"Unknown atlas id(s) for lesion-metrics overlap: {unknown}. "
            f"Available: {sorted(available_ids)}")

    stats = lqtpy.lesion_stats(lesion_path, threshold=threshold)
    overlap = {aid: lqtpy.atlas_overlap(lesion_path, aid, threshold=threshold)
               for aid in wanted}

    return {
        "lesion_stats": stats,
        "atlas_overlap": overlap,
        "provenance": {
            "engine": "lqtpy",
            "version": getattr(lqtpy, "__version__", "unknown"),
            "threshold": threshold,
            "resampling": "lesion→atlas grid",
        },
    }


# --------------------------------------------------------------------------- #
# Quality control: lqtpy.qc.check() -- sparse slices, flat single-slice
# sheets, hollow outlines, tiny specks, brain-mask checks, header problems.
# See LQTpy's lqtpy/qc.py module docstring for what each check id means; the
# frontend's drawing-QC confirmation dialog (DrawingPanel.jsx) renders
# `message`/`suggestion` almost verbatim, modelled on that same report text.
# --------------------------------------------------------------------------- #

QC_TIERS = ("fast", "full")


def run_qc(lesion_path, *, mni: bool = True, threshold: float = DEFAULT_THRESHOLD,
           context: "dict | None" = None, tier: "str | None" = None) -> dict:
    """Quality-control flags for one lesion.

    lqtpy 0.6.0 and newer: `lqtpy.qc.assess()`, which also grades each finding
    and says where it is, and sums the mask up as a `verdict` and `score`.
    `context` is what the drawing tool knows that the saved mask doesn't show
    (which plane it was drawn on, ...) and `tier` ("fast" skips the slower
    plausibility checks). Both are passed through untouched: lqtpy ignores
    unknown context keys and drops bad values itself.

    lqtpy 0.5.x: `lqtpy.qc.check()`. It has neither parameter, so they are
    simply not sent, and `verdict` / `score` / `qc_version` / `needs_attention`
    come back as None.
    The `flags` list has the same shape either way (0.6.0 only adds fields).

    `mni=False` skips the brain-mask checks (`outside_brain`, `not_mni`) --
    for a lesion drawn on a custom native-space base (not the MNI152
    template), those would false-alarm on every drawing.

    Raises `LqtpyUnavailableError` (503) when lqtpy itself isn't installed,
    OR when it's installed but predates the `qc` module -- see `qc_available()`.
    Lets lqtpy's own typed errors (InvalidLesionError/GeometryError for bad
    input) propagate, same as `compute_metrics`; the router maps them via
    `status_code_for`.
    """
    if not qc_available():
        if _ensure_lqtpy() is None:
            raise LqtpyUnavailableError()
        raise LqtpyUnavailableError(
            f"This backend's lqtpy (version {version()}) does not include the "
            "qc module -- lesion quality checks need lqtpy 0.5.0 or newer."
        )
    tier = tier if tier in QC_TIERS else "full"
    verdict = score = qc_version = needs_attention = None
    if hasattr(lqtpy.qc, "assess"):
        # lqtpy 0.8.0+: each finding also carries `advice` ({action, text,
        # fix_id, adds_voxels}), plain words for the person fixing the mask.
        advice = {"advice": True} if "qc.advice" in features() else {}
        result = lqtpy.qc.assess(lesion_path, threshold=threshold, mni=mni,
                                 context=context or None, tier=tier).to_dict(**advice)
        flags = result.get("findings", [])
        verdict, score = result.get("verdict"), result.get("score")
        qc_version = result.get("qc_version")
        needs_attention = result.get("needs_attention")
    else:
        tier = "full"       # the only thing 0.5.x can run
        flags = [f.to_dict() for f in lqtpy.qc.check(lesion_path, threshold=threshold, mni=mni)]
    return {
        "flags": flags,
        "verdict": verdict,
        "score": score,
        "qc_version": qc_version,
        # lqtpy's own answer to "should this interrupt the user": true only for a
        # Check or a Problem. None on an lqtpy that doesn't say (the frontend
        # then decides from the findings, lib/lesionQc.js).
        "needs_attention": needs_attention,
        "provenance": {
            "engine": "lqtpy.qc",
            "version": getattr(lqtpy, "__version__", "unknown"),
            "threshold": threshold,
            "mni": mni,
            "tier": tier,
        },
    }


# Findings whose automatic fix only REMOVES voxels lqtpy is sure don't belong.
# lqtpy can also fill gaps, holes and outlines (qc.FIXABLE), but those add
# lesion it inferred rather than voxels anyone drew, so they stay manual.
QC_FIX_IDS = ("specks", "strokes", "edge_artifact", "outside_brain")


def run_qc_fix(lesion_path, finding_ids, *, threshold: float = DEFAULT_THRESHOLD,
               context: "dict | None" = None, return_fixed: bool = False) -> dict:
    """Which voxels lqtpy's own fix would remove, for the given findings.

    Returns the `removed` mask (as a gzipped NIfTI on the lesion's own grid,
    base64) rather than the fixed lesion: the caller applies the removal to
    its drawing as one undoable edit, which keeps the pen colours that a
    rebuilt binary mask would lose. With `return_fixed` (a loaded mask, fixed
    as a copy) it also returns `fixed_mask`: the mask itself with those voxels
    set to 0, its own values and data type kept. Raises UnfixableFindingError (400) for an
    id outside QC_FIX_IDS and LqtpyUnavailableError (503) when lqtpy has no
    `qc.fix` (it arrived in 0.6.0).
    """
    import base64
    import gzip
    import nibabel as nib
    import numpy as np

    if not qc_available() or not hasattr(lqtpy.qc, "fix"):
        raise LqtpyUnavailableError(
            f"This backend's lqtpy (version {version()}) cannot fix findings -- "
            "that needs lqtpy 0.6.0 or newer.")
    ids = list(dict.fromkeys(finding_ids or []))
    bad = [i for i in ids if i not in QC_FIX_IDS]
    if not ids or bad:
        raise UnfixableFindingError(
            f"Only these findings can be fixed automatically: {', '.join(QC_FIX_IDS)}"
            + (f" (asked for: {', '.join(bad)})" if bad else ""))
    _fixed, report = lqtpy.qc.fix(lesion_path, ids, threshold=threshold, context=context or None)
    removed = np.asarray(report["removed"], dtype=bool)
    src = nib.load(str(lesion_path))
    if removed.shape != tuple(src.shape[:3]):
        raise LesionMetricsError(
            f"lqtpy returned a {removed.shape} mask for a {tuple(src.shape[:3])} lesion")
    out = nib.Nifti1Image(removed.astype(np.uint8), src.affine)
    out.set_qform(src.header.get_qform(), code=int(src.header["qform_code"]))
    out.set_sform(src.header.get_sform(), code=int(src.header["sform_code"]))
    result = {
        "voxels_removed": int(removed.sum()),
        "applied": list(report.get("applied") or []),
        "skipped": report.get("skipped") or [],
        "removed_mask": base64.b64encode(gzip.compress(out.to_bytes())).decode("ascii"),
        "provenance": {"engine": "lqtpy.qc.fix", "version": getattr(lqtpy, "__version__", "unknown"),
                       "threshold": threshold},
    }
    if return_fixed:
        data = np.asanyarray(src.dataobj).copy()
        data[removed] = 0   # a 3-D index also clears every volume of a 4-D file
        fixed = nib.Nifti1Image(data, src.affine, src.header)
        result["fixed_mask"] = base64.b64encode(gzip.compress(fixed.to_bytes())).decode("ascii")
    return result


# --------------------------------------------------------------------------- #
# lqtpy 0.8.0 for drawing tools (lqtpy docs/INTEGRATION.md): fix previews, a
# live check while drawing, and comparing two masks. Each runs only when
# features() lists it; on an older lqtpy it answers 503 and the frontend,
# which reads the same list from /lesion/capabilities, never asks.
# --------------------------------------------------------------------------- #

def _require(feature: str, what: str) -> None:
    if feature not in features():
        if _ensure_lqtpy() is None:
            raise LqtpyUnavailableError()
        raise LqtpyUnavailableError(
            f"This backend's lqtpy (version {version()}) cannot {what} -- "
            "that needs lqtpy 0.8.0 or newer.")


def _mask_b64(mask, like) -> str:
    """A boolean mask as a gzipped uint8 NIfTI on `like`'s grid (its header
    transforms kept), base64: what the frontend loads into the drawing grid."""
    import base64
    import gzip
    import nibabel as nib
    import numpy as np
    out = nib.Nifti1Image(np.asarray(mask, dtype=np.uint8), like.affine)
    out.set_qform(like.header.get_qform(), code=int(like.header["qform_code"]))
    out.set_sform(like.header.get_sform(), code=int(like.header["sform_code"]))
    return base64.b64encode(gzip.compress(out.to_bytes())).decode("ascii")


def run_fix_plan(lesion_path, finding_ids=None, *, threshold: float = DEFAULT_THRESHOLD,
                 context: "dict | None" = None, mni: bool = True) -> dict:
    """Every fix lqtpy can make for this mask (or for `finding_ids`), each
    worked out on its own from the mask as it is, for a preview: the voxels it
    would add and remove, as masks on the lesion's own grid. Nothing is
    written. The caller applies one as a single undoable edit and then plans
    again (fixes can overlap). Unlike run_qc_fix this includes the fixes that
    ADD voxels (gaps, holes, outlines): the person sees them before choosing."""
    import nibabel as nib
    _require("qc.fix_plan", "preview fixes")
    src = nib.load(str(lesion_path))
    plan = lqtpy.qc.fix_plan(src, threshold=threshold, context=context or None,
                             ids=list(finding_ids) if finding_ids else None, mni=mni)
    fixes = []
    for e in plan:
        if tuple(e["added"].shape) != tuple(src.shape[:3]):
            raise LesionMetricsError(
                f"lqtpy returned a {e['added'].shape} mask for a {tuple(src.shape[:3])} lesion")
        fix = {k: e.get(k) for k in ("id", "label", "action", "advice", "adds_voxels")}
        fix["voxels_added"], fix["voxels_removed"] = int(e["voxels_added"]), int(e["voxels_removed"])
        fix["added_mask"], fix["removed_mask"] = _mask_b64(e["added"], src), _mask_b64(e["removed"], src)
        fixes.append(fix)
    return {"fixes": fixes, "provenance": {"engine": "lqtpy.qc.fix_plan", "version": version(),
                                           "threshold": threshold}}


# One lqtpy QC session per open drawing (keyed by an id the frontend picks), so
# each stroke is checked in memory: no file is written per stroke, and an
# unchanged drawing returns the last result at once. A few at most; the oldest
# goes first. A session lives as long as its drawing, or until it is pushed out.
LIVE_SESSIONS_MAX = 4
_LIVE: "dict[str, tuple]" = {}
_LIVE_LOCK = threading.Lock()


def live_check(key: str, nifti_bytes: bytes, *, mni: bool = True,
               context: "dict | None" = None, tier: "str | None" = None) -> dict:
    """Check the drawing in `nifti_bytes` (the same NIfTI Save would upload)
    in its live session: the result has run_qc's shape. The session holds no
    file, so header problems are not reported here; Save still checks the file."""
    import gzip
    import json
    import nibabel as nib
    import numpy as np
    _require("qc.session", "check a drawing while it is drawn")
    raw = gzip.decompress(nifti_bytes) if nifti_bytes[:2] == b"\x1f\x8b" else nifti_bytes
    img = nib.Nifti1Image.from_bytes(raw)
    mask = np.asanyarray(img.dataobj)
    tier = tier if tier in QC_TIERS else "fast"
    # A new grid, base or drawing context starts a new session.
    sig = (mask.shape, np.round(img.affine, 5).tobytes(), bool(mni), json.dumps(context or {}, sort_keys=True))
    with _LIVE_LOCK:
        entry = _LIVE.pop(key, None)
        if entry is None or entry[1] != sig:
            entry = (lqtpy.qc.Session(mask=mask, affine=img.affine, context=context or None, mni=mni), sig)
        else:
            entry[0].set_mask(mask)
        _LIVE[key] = entry
        while len(_LIVE) > LIVE_SESSIONS_MAX:
            _LIVE.pop(next(iter(_LIVE)))
    checked = entry[0].check(tier=tier)
    result = checked.to_dict(advice=True) if checked is not None else {}
    return {
        "flags": result.get("findings", []),
        "verdict": result.get("verdict"),
        "score": result.get("score"),
        "qc_version": result.get("qc_version"),
        "needs_attention": result.get("needs_attention"),
        "provenance": {"engine": "lqtpy.qc.Session", "version": version(), "mni": mni, "tier": tier},
    }


def live_close(key: str) -> bool:
    with _LIVE_LOCK:
        return _LIVE.pop(key, None) is not None


def run_compare(a_path, b_path, *, threshold: float = DEFAULT_THRESHOLD) -> dict:
    """What changed from mask `a` to mask `b` (a baseline and a follow-up, or
    two drawings of one lesion): volume change, Dice / Jaccard, centroid shift
    and the regions gained, lost and changed, by lqtpy.compare. Both masks must
    be in the same space; exact on a shared grid, on the 1 mm MNI grid otherwise."""
    import json
    _require("compare", "compare two masks")
    out = lqtpy.compare(str(a_path), str(b_path), threshold=threshold)
    return json.loads(json.dumps(out, default=float))   # plain JSON: no numpy scalars


# --------------------------------------------------------------------------- #
# overlap_model mapping: compute_metrics() -> the shape the frontend, the
# One-Click Summary render worker, and the report section builders all
# consume. MIRRORS frontend/src/lib/lesionReport.js's resolveLesionAtlasMetrics
# (the `const rows = records.map(...)` block and the `volume`/`provenance`
# object literals just above it) field-for-field. Keep the two in lockstep by
# hand -- there is no shared schema file; backend/tests/test_lesion_metrics.py
# pins this mapping so the two can't silently drift apart.
# --------------------------------------------------------------------------- #

def _row_from_record(r: dict) -> dict:
    """One lqtpy atlas_overlap() record -> the row shape report/sections.js
    and OverlapPanel already render (label/regionName/group/voxelCount/
    regionVoxelCount/percentOfLesion/percentOfRegion). Mirrors the
    `rows = records.map(...)` block in resolveLesionAtlasMetrics
    (frontend/src/lib/lesionReport.js) -- LesionVoxels->voxelCount,
    PercentDamage->percentOfRegion, PercentOfLesion->percentOfLesion.
    """
    return {
        "label": r["LabelID"],
        "regionName": r["RegionName"],
        "group": r["Group"],
        "voxelCount": r["LesionVoxels"],
        "regionVoxelCount": r["RegionVoxels"],
        "percentOfLesion": r["PercentOfLesion"],
        "percentOfRegion": r["PercentDamage"],
    }


def build_overlap_model(result: dict, atlas_names: "dict[str, str]") -> dict:
    """compute_metrics()'s return -> {volume, atlasBreakdowns[], excludedAtlases,
    provenance} -- the SAME overlap-model shape
    resolveLesionAtlasMetrics()/buildLesionReportModel() build in
    frontend/src/lib/lesionReport.js, and that summary_render_worker.py's CSV
    writer and lib/report/sections.js's section builders already consume.

    Pure function, no I/O: `atlas_names` is {atlas_id: display_name} for
    every id present in `result["atlas_overlap"]`, already resolved by the
    caller (see deps.py's _run_summary_job) via atlas_registry, the same way
    the frontend passes `a.name` from its already-loaded atlas list.
    `excludedAtlases` is always `[]` here -- the caller (which knows which
    requested ids were NOT bridged) fills that in, mirroring
    resolveLesionAtlasMetrics's own `excludedAtlases` construction.

    rows are sorted descending by voxelCount, matching both the JS engine's
    ordering and resolveLesionAtlasMetrics's explicit re-sort after mapping.
    """
    stats = result.get("lesion_stats") or {}
    volume_mm3 = stats.get("volume_mm3")
    volume = {
        "voxelCount": stats.get("n_voxels", 0),
        "mm3": volume_mm3 or 0,
        "cm3": stats.get("volume_cc") if stats.get("volume_cc") is not None
               else ((volume_mm3 / 1000) if volume_mm3 is not None else 0),
        "centroidMM": stats.get("center_of_mass_mm"),
    }
    atlas_breakdowns = []
    for atlas_id, records in (result.get("atlas_overlap") or {}).items():
        rows = [_row_from_record(r) for r in (records or [])]
        rows.sort(key=lambda r: r["voxelCount"], reverse=True)
        atlas_breakdowns.append({
            "atlasId": atlas_id,
            "atlasName": atlas_names.get(atlas_id, atlas_id),
            "rows": rows,
            "voxelGrid": "atlas",
        })
    prov = result.get("provenance") or {}
    return {
        "volume": volume,
        "atlasBreakdowns": atlas_breakdowns,
        "excludedAtlases": [],
        "provenance": {
            "engine": prov.get("engine", "lqtpy"),
            "version": prov.get("version"),
            "threshold": prov.get("threshold"),
            "resampling": "atlas-grid",
            "fallback": False,
            "fallbackReason": None,
        },
    }


def disconnection_index_available() -> bool:
    """Whether lqtpy's per-tract DISCONNECTION index is present, i.e. whether
    `lqtpy.api.tract_disconnection` can run. This index is built locally
    (tools/build_discon_index.py) and is NOT the tract-overlap proxy data
    bundled in the wheel; probing the proxy here would report `true` on every
    install even though disconnection would fail. Never raises: any failure
    is reported as unavailable."""
    if _lqtpy_datasets is None:
        return False
    try:
        return bool(_lqtpy_datasets.discon_index_available())
    except Exception:  # noqa: BLE001 -- capability probe must never raise
        return False


# --------------------------------------------------------------------------- #
# Report fragments: lqtpy's embeddable HTML sections for parts of the report
# MRLatte doesn't render itself (morphometry detail, network rollup,
# per-tract streamline disconnection -- see lqtpy/report/fragments.py).
#
# Deliberately NOT embedded by MRLatte's report composer (see
# frontend/src/lib/lesionReport.js's resolveReportFragments): "parcel_damage"
# duplicates the atlas-overlap table MRLatte already renders from these same
# lqtpy numbers (build_overlap_model, above), and "tract_proxy" is a coarse
# voxel-overlap proxy that must never stand in for real disconnection. Both
# are still implemented here so the endpoint's section allowlist matches
# lqtpy.report.style.VALID_SECTIONS honestly -- a caller that explicitly asks
# for them gets them, MRLatte's own report composer just never does.
# --------------------------------------------------------------------------- #

#: MRLatte's own report theme (frontend/src/lib/report/render.js's REPORT_CSS)
#: mapped onto ReportStyle's four colour knobs, so lqtpy's fragments read as
#: part of MRLatte's report rather than a visually foreign insert:
#:   accent      -> .stat-card's default --accent / primary blue
#:   text        -> .stat-value / banner's darkest tone
#:   muted_text  -> .stat-label / .section-title
#:   border      -> .data-table / .stat-card borders
#:   surface     -> .stat-card / .data-table background
#:   row_stripe  -> .pill / .img-panel-header background
#: ReportStyle has no font knob -- fragments.stylesheet() sets
#: `font-family: inherit` on .lqt-root, so it already inherits MRLatte's own
#: body font with no extra mapping needed.
MRLATTE_REPORT_THEME = {
    "accent": "#2563eb",
    "text": "#0f172a",
    "muted_text": "#64748b",
    "border": "#e2e8f0",
    "surface": "#f8fafc",
    "row_stripe": "#f1f5f9",
}


def _build_report_style(theme, ReportStyle):
    """MRLatte's theme, with any caller-supplied `theme` dict overriding
    individual colour keys. Unknown keys or a value ReportStyle itself
    rejects as an implausible CSS colour both raise InvalidThemeError (4xx) --
    never a raw ValueError/KeyError leaking out as a 500."""
    kwargs = dict(MRLATTE_REPORT_THEME)
    if theme:
        unknown = sorted(set(theme) - set(MRLATTE_REPORT_THEME))
        if unknown:
            raise InvalidThemeError(
                f"Unknown theme key(s) {unknown}; allowed: {sorted(MRLATTE_REPORT_THEME)}")
        for key in MRLATTE_REPORT_THEME:
            if key in theme:
                kwargs[key] = theme[key]
    try:
        return ReportStyle(**kwargs)
    except ValueError as exc:
        raise InvalidThemeError(str(exc)) from exc


def network_rollup_eligible(atlas_id: str) -> "tuple[bool, str | None]":
    """Whether `atlas_id` carries genuine per-region network/group
    assignments lqtpy.network_rollup_for can roll up into more than one
    bucket. `_label_dict_for` builds each label's Group from the atlas's
    `hemi` field -- for a rollup to mean anything, at least two distinct
    non-empty Group values must exist across the atlas's labels (lqtpy's own
    docs: network_rollup_for is "intended for the Schaefer atlas, whose Group
    column is the Yeo network token").

    As of writing, every MRLatte atlas ships `hemi: null` for every label
    (verified against data/modules/atlases/*/*.labels.json) -- including
    yeo7 ("kind": "networks"), whose *regions* already ARE the Yeo-7 networks
    one-for-one, so a rollup would just collapse all of them back into a
    single meaningless bucket; that atlas's per-network breakdown is already
    exactly what MRLatte's own atlas-overlap section shows when yeo7 is
    selected. So this is False for every currently-bridged atlas -- the
    check stays generic (rather than hardcoded False) so a future atlas with
    real sub-region network grouping is picked up automatically."""
    d = _descriptor_for(atlas_id)
    if d is None:
        return False, f"atlas '{atlas_id}' is not bridged into lqtpy."
    labels = _label_dict_for(d)
    groups = {group for (_name, group) in labels.values() if group}
    if len(groups) < 2:
        return False, (
            f"atlas '{atlas_id}' has no per-region network/group assignment for lqtpy to "
            "roll up (network_rollup_for is meant for an atlas whose regions are grouped "
            "into functional networks, e.g. Schaefer parcels grouped by Yeo-7 network); "
            "MRLatte's own atlas-overlap section already shows this atlas's regions."
        )
    return True, None


def build_report_fragments(lesion_path, atlas_ids, sections, threshold: float = DEFAULT_THRESHOLD,
                            theme: "dict | None" = None) -> dict:
    """lqtpy HTML fragments (+ stylesheet) for the requested `sections`, for
    one lesion. `sections` is validated against lqtpy.report.style.VALID_SECTIONS
    (unknown id -> UnknownSectionError, 4xx). Every requested atlas id is
    validated against the currently-bridged set exactly like compute_metrics
    does (unknown id -> UnknownAtlasIdError, 4xx) -- so no caller-supplied
    string (atlas id or section id) is ever used to build HTML; the router-
    facing values (atlas display name) that DO reach the fragment HTML come
    from MRLatte's own atlas registry, and lqtpy's fragment builders
    HTML-escape every data value regardless.

    Returns {"stylesheet": str, "fragments": {kind: html}, "unavailable":
    {kind: reason}, "provenance": {...}}. A section that can't be rendered
    (disconnection index not built, no atlas carries network/group data, ...)
    lands in `unavailable` with an actionable reason instead of failing the
    whole request; a genuinely bad lesion/atlas (InvalidLesionError,
    GeometryError, UnknownAtlasError) still raises, since every section would
    fail identically.
    """
    if _ensure_lqtpy() is None:
        raise LqtpyUnavailableError()

    from lqtpy.report import fragments as report_fragments
    from lqtpy.report.style import ReportStyle, VALID_SECTIONS
    from lqtpy.errors import DataUnavailableError, MissingDependencyError

    wanted_sections = list(sections or [])
    unknown_sections = sorted(set(wanted_sections) - set(VALID_SECTIONS))
    if unknown_sections:
        raise UnknownSectionError(
            f"Unknown report section id(s) {unknown_sections}; valid ids: {sorted(VALID_SECTIONS)}")

    style = _build_report_style(theme, ReportStyle)

    sync_atlases()
    bridged = set(_bridged_ids())
    wanted_atlases = list(atlas_ids or [])
    unknown_atlases = [a for a in wanted_atlases if a not in bridged]
    if unknown_atlases:
        raise UnknownAtlasIdError(
            f"Unknown atlas id(s) for report fragments: {unknown_atlases}. "
            f"Available: {sorted(bridged)}")
    out_fragments: "dict[str, str]" = {}
    unavailable: "dict[str, str]" = {}

    for kind in wanted_sections:
        try:
            if kind == "morphometry":
                stats = lqtpy.lesion_stats(lesion_path, threshold=threshold)
                out_fragments[kind] = report_fragments.morphometry_fragment(stats, style)

            elif kind == "disconnection":
                if not disconnection_index_available():
                    unavailable[kind] = (
                        "not available -- the disconnection index isn't built on this "
                        "machine. Build it locally with lqtpy's tools/build_discon_index.py, "
                        "then point LQTPY_DATA_HOME at the directory holding the built index "
                        "and restart the backend."
                    )
                else:
                    records = lqtpy.tract_disconnection(lesion_path, threshold=threshold)
                    out_fragments[kind] = report_fragments.disconnection_fragment(records, style)

            elif kind == "tract_proxy":
                records = lqtpy.tract_proxy_overlap(lesion_path, threshold=threshold)
                out_fragments[kind] = report_fragments.tract_proxy_fragment(records, style)

            elif kind == "parcel_damage":
                if not wanted_atlases:
                    unavailable[kind] = "no atlas_ids were provided for parcel_damage."
                    continue
                parts = []
                for aid in wanted_atlases:
                    records = lqtpy.atlas_overlap(lesion_path, aid, threshold=threshold)
                    name = (_descriptor_for(aid) or {}).get("name", aid)
                    parts.append(report_fragments.parcel_damage_fragment(records, name, style))
                out_fragments[kind] = "".join(parts)

            elif kind == "network_rollup":
                if not wanted_atlases:
                    unavailable[kind] = "no atlas_ids were provided for network_rollup."
                    continue
                parts = []
                reasons = []
                for aid in wanted_atlases:
                    eligible, reason = network_rollup_eligible(aid)
                    if not eligible:
                        reasons.append(f"{aid}: {reason}")
                        continue
                    records = lqtpy.network_rollup_for(lesion_path, aid, threshold=threshold)
                    parts.append(report_fragments.network_rollup_fragment(records, style))
                if parts:
                    out_fragments[kind] = "".join(parts)
                elif reasons:
                    unavailable[kind] = "; ".join(reasons)
        except (DataUnavailableError, MissingDependencyError) as exc:
            # Environment gap for THIS section only (e.g. a missing optional
            # data file) -- report it and keep computing the rest, rather than
            # failing sections that don't depend on it.
            unavailable[kind] = str(exc)

    provenance = {
        "engine": "lqtpy",
        "version": getattr(lqtpy, "__version__", "unknown"),
        "threshold": threshold,
        "disconnectionIndexAvailable": disconnection_index_available(),
    }
    return {
        "stylesheet": report_fragments.stylesheet(style),
        "fragments": out_fragments,
        "unavailable": unavailable,
        "provenance": provenance,
    }


def status_code_for(exc: Exception) -> int:
    """Map an exception raised by this module or by lqtpy to an HTTP status
    code, for callers that build their own response instead of relying on
    the router's exception handling."""
    if isinstance(exc, LesionMetricsError):
        return exc.status_code
    if lqtpy is not None:
        from lqtpy.errors import (
            InvalidLesionError, GeometryError, UnknownAtlasError,
            MissingDependencyError, DataUnavailableError,
        )
        if isinstance(exc, (InvalidLesionError, GeometryError, UnknownAtlasError)):
            return 400
        if isinstance(exc, (MissingDependencyError, DataUnavailableError)):
            return 500
    return 500
