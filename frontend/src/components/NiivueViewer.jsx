import React, { useEffect, useRef, useState, useImperativeHandle, forwardRef } from "react";
import { Niivue, SLICE_TYPE, MULTIPLANAR_TYPE, SHOW_RENDER, DRAG_MODE } from "@niivue/niivue";
import { toast } from "sonner";
import { VISFATLAS_COLORMAP } from "@/lib/visfAtlasColormap";
import { computeErasedFootprint, planeGeom, extractSliceMask } from "@/lib/drawInterpolate";
import { DrawHistory, rleEncode, rleDecode } from "@/lib/drawHistory";
import { installTractRenderer, uninstallTractRenderer } from "@/lib/gl/tractRenderer";
import { DEFAULT_TRACT_RENDER, sliderToThicknessMM } from "@/lib/gl/tractSettings";
import { installVolumeClipPass, uninstallVolumeClipPass } from "@/lib/gl/volumeClip";
import { installCustomRenderShader, uninstallCustomRenderShader } from "@/lib/gl/volumeRenderShader";
import { installSliceBackgroundShader, setSliceBackgroundClip, uninstallSliceBackgroundShader } from "@/lib/gl/sliceBackgroundShader";
import { MULTIPLANAR_GRID_LAYOUT } from "@/lib/viewer/layoutConstants";
import { MEASURE_COLORS_RGB, MEASURE_NBANDS } from "@/lib/viewer/meshGeometry";
import { buildViewerContext } from "@/lib/viewer/context";
import { createMeshApi } from "@/lib/viewer/meshApi";
import { createNavigationApi } from "@/lib/viewer/navigation";
import { createMarkersApi } from "@/lib/viewer/markers";
import { createEffectsApi } from "@/lib/viewer/effects";
import { getPref } from "@/lib/preferences";
import { createLayoutApi } from "@/lib/viewer/layout";
import { createVolumeApi } from "@/lib/viewer/volumeApi";
import { createFrameApi } from "@/lib/viewer/frameApi";
import { createScreenshotApi } from "@/lib/viewer/screenshot";
import { createQualityController, LEVELS } from "@/lib/viewer/interactiveQuality";
import { noteRenderer, softwareGL, SOFTWARE_STEP_SCALE } from "@/lib/viewer/softwareGL";
import { createSegmentationApi } from "@/lib/viewer/segmentation";
import { createDrawingApi } from "@/lib/viewer/drawingApi";
import { createPointerMath } from "@/lib/viewer/pointerMath";
import { createZoomMath } from "@/lib/viewer/zoomMath";
import { windowFromDrag } from "@/lib/windowDrag";

// How long the active-tile highlight stays visible after the last interaction
// before fading out (see tileHighlightVisible below).
const TILE_HIGHLIGHT_IDLE_MS = 2000;

// True black, matching a scan's own black background (owner, inbox 25 Nov:
// a near-black canvas looked jarring around the image).
const CANVAS_BACK = { black: [0, 0, 0, 1], white: [1, 1, 1, 1] };

const NiivueViewer = forwardRef(function NiivueViewer(
  { baseVolume, sliceType = "multiplanar", activeOrientation = 0, onReady, onLocationChange, onError, onDoubleClickSlice, onClipRotateDelta, onWindowDrag, onFrameChange, clipEnabled = false, tractRender = DEFAULT_TRACT_RENDER, drawToolLabel = "", whiteBackground = false },
  ref
) {
  const canvasRef = useRef(null);
  const fxLayerRef = useRef(null);
  // Backing-store scale for the multi-view modes: 1, or less while the 3D view
  // is moving and frames run slow (Preferences, "Faster 3D while moving", or
  // Performance mode), as Blender does. Only ever below 1 in a 3D-only layout.
  const renderScaleRef = useRef(1);
  // Ends any "faster 3D while moving" interaction at once; set by the canvas
  // effect, called before every capture.
  const ensureStillRef = useRef(null);
  const [previewBadge, setPreviewBadge] = useState(null); // {left,top} CSS px | null
  const nvRef = useRef(null);
  const [loaded, setLoaded] = useState(false);
  // Why the first base-volume load failed (null while loading or loaded).
  // Without it the loading overlay below stayed up forever on a failure.
  const [loadError, setLoadError] = useState(null);
  // Stable refs to track volumes by our application id
  const volumeMap = useRef(new Map()); // id -> NVImage
  const meshMap = useRef(new Map());   // id -> mesh
  const hiddenLabelLayers = useRef({});
  // Measurement point markers (ruler A/B, midline landmark): a single
  // connectome-derived mesh holds the 3D spheres; measurementPointsRef is the
  // source of truth the 2D-overlay and 3D-hover-label projections read from.
  const measurementMeshRef = useRef(null);
  const measurementPointsRef = useRef([]); // [{id,mm,label}]
  const [measure2D, setMeasure2D] = useState([]);     // [{id,label,colorIdx,x,y}] CSS px
  const [measureHover, setMeasureHover] = useState(null); // {id,label,colorIdx,x,y} | null
  // Near-black canvas by default, in both themes: a dark surround is what
  // scans are read against. The optional white background (Dashboard's
  // toggle, for figures and screenshots) also lets the canvas show through
  // the empty space round the head in the 2D slices
  // (lib/gl/sliceBackgroundShader.js); dark tissue such as CSF stays black.
  const whiteBackgroundRef = useRef(whiteBackground);
  useEffect(() => {
    whiteBackgroundRef.current = whiteBackground;
    const nv = nvRef.current;
    if (!nv) return;
    nv.opts.backColor = whiteBackground ? CANVAS_BACK.white : CANVAS_BACK.black;
    setSliceBackgroundClip(nv, whiteBackground);
    try { nv.drawScene(); } catch (_e) {}
  }, [whiteBackground]);
  const baseRef = useRef(baseVolume);
  React.useEffect(() => { baseRef.current = baseVolume; }, [baseVolume]);
  // Keep the LATEST onDoubleClickSlice callback in a ref so the canvas
  // dblclick listener (registered once at mount) always invokes the freshest
  // closure — otherwise it captures the initial `asymmetric=false` state
  // and the swap is a no-op forever.
  const onDoubleClickSliceRef = useRef(onDoubleClickSlice);
  React.useEffect(() => { onDoubleClickSliceRef.current = onDoubleClickSlice; }, [onDoubleClickSlice]);
  // Same stale-closure guard for onLocationChange: nv.onLocationChange is
  // bound once at mount, so route through a ref to always call the freshest
  // callback (otherwise crosshair-driven features see stale state).
  const onLocationChangeRef = useRef(onLocationChange);
  React.useEffect(() => { onLocationChangeRef.current = onLocationChange; }, [onLocationChange]);
  // Same stale-closure guard for onFrameChange (4D frame stepper): nv.onFrameChange
  // is bound once at mount too.
  const onFrameChangeRef = useRef(onFrameChange);
  React.useEffect(() => { onFrameChangeRef.current = onFrameChange; }, [onFrameChange]);
  // Item 102 (6d) / item 104: fires (deltaAzDeg, deltaElDeg) for a right-drag
  // over the 3D render tile. DELTAS, not absolutes: Dashboard folds them into
  // clipAz/clipEl with a functional setState, so the drag always continues
  // from whatever the sliders currently say (moving a slider mid-session no
  // longer snaps back to the last drag's values on the next drag). Deliberately
  // NOT wired to nv.onAzimuthElevationChange — the render camera (left-drag)
  // and the clip plane (right-drag) are now fully independent.
  const onClipRotateDeltaRef = useRef(onClipRotateDelta);
  React.useEffect(() => { onClipRotateDeltaRef.current = onClipRotateDelta; }, [onClipRotateDelta]);
  // Right-drag windowing of the base: fires { phase: "start" | "move" | "end",
  // lo, hi, level, width, gmin, gmax, startLevel, startWidth, clientX, clientY,
  // fine } so Dashboard can show the readout and, at the end, sync the base card.
  const onWindowDragRef = useRef(onWindowDrag);
  React.useEffect(() => { onWindowDragRef.current = onWindowDrag; }, [onWindowDrag]);
  // Right-drag over the render tile only rotates the clip plane while the
  // plane is actually engaged; with it off, right-drag there does nothing.
  const clipEnabledRef = useRef(clipEnabled);
  React.useEffect(() => { clipEnabledRef.current = clipEnabled; }, [clipEnabled]);
  // Holds the latest click-to-segment completion callback (set via the
  // imperative handle). Niivue fires onClickToSegment with {mm3, mL}.
  const clickToSegmentCb = useRef(null);
  const baseFileRef = useRef(null); // retains the last File loaded as base volume
  // mrview-parity tractography render state, read live inside the drawMesh3D
  // wrapper (lib/gl/tractRenderer.js) every frame — changing it never
  // rebuilds a buffer, only its uniform reads change. Seeded from
  // tractSettings.js's DEFAULT_TRACT_RENDER rather than an inline literal; thicknessMM
  // is derived once here and again on every setTractRenderOptions/thicknessUI
  // patch (sliderToThicknessMM), since the renderer reads thicknessMM, not
  // thicknessUI.
  const tractRenderStateRef = useRef({
    ...DEFAULT_TRACT_RENDER,
    thicknessMM: sliderToThicknessMM(DEFAULT_TRACT_RENDER.thicknessUI),
  });

  // Coalesces GL texture rebuild + redraw into a single call per animation
  // frame. withVolumeUpdate=true is for callers that mutated a volume's GL
  // texture (cal_min/cal_max, colormap, etc.) and need updateGLVolume() before
  // the redraw — that rebuild is genuinely expensive, so it stays batched to
  // at most once per rAF tick. (No current caller actually passes true — every
  // real call site below passes false — but the batching is kept here for
  // whichever future caller needs it, per the original "sliders firing
  // updateGLVolume() every tick made drags laggy" rationale.)
  //
  // SMALL-FIXES item 117 ("new buttons don't update the canvas until the
  // canvas is interacted with"): withVolumeUpdate=false used to ALSO defer
  // through requestAnimationFrame, sharing the same coalescing as the
  // (unused) true path. Every current caller passes false — clip plane, drag
  // mode, orientation labels, radiological convention, tract render options,
  // per-tract clip/visible/opacity, wheel/right-drag zoom — and every one of
  // them could exhibit the deferred-frame bug below: when the call is the tail
  // end of a React effect (Dashboard
  // pushing a prop into the viewer via the imperative handle, not a raw
  // pointer event), the deferred rAF frequently never visibly lands, so the
  // canvas only picks up the change once an unrelated canvas interaction
  // triggers niivue's OWN native drawScene() and incidentally reads the
  // already-updated state. A3.4 fixed this for one control (meshThicknessOn2D)
  // by having that effect call nv.drawScene() directly instead of routing
  // through here. This generalizes the same fix to every withVolumeUpdate=false
  // caller in one place instead of requiring each new button to remember to
  // route around scheduleRedraw. It does NOT reintroduce the drag jank the
  // batching was written for: that jank was specifically updateGLVolume()'s
  // texture reupload, which no false-path caller ever triggers — drawScene()
  // alone, called synchronously even on every tick of a rapid slider/right-
  // drag (e.g. tract opacity, zoom), costs one extra GPU draw per pointer
  // event, not a texture rebuild, matching how niivue's own native drag
  // handlers already redraw synchronously per pointermove.
  const redrawRafRef = useRef(null);
  const pendingVolumeUpdateRef = useRef(false);
  const scheduleRedraw = (withVolumeUpdate = true) => {
    const nv = nvRef.current;
    if (!nv) return;
    if (!withVolumeUpdate) {
      try { nv.drawScene(); } catch (_e) {}
      return;
    }
    pendingVolumeUpdateRef.current = true;
    if (redrawRafRef.current != null) return;
    redrawRafRef.current = requestAnimationFrame(() => {
      redrawRafRef.current = null;
      try {
        if (pendingVolumeUpdateRef.current) {
          pendingVolumeUpdateRef.current = false;
          nv.updateGLVolume();
        }
        nv.drawScene();
      } catch (_e) {}
    });
  };
  // Drawing coordination: fired when a stroke starts on the canvas (draw-start),
  // and after a stroke commits (draw-commit) with interpolation availability.
  const drawStartCb = useRef(null);
  const drawCommitCb = useRef(null);
  // History of recently drawn slices: { axCorSag, slice, label }, newest last.
  const lastDraws = useRef([]);
  // Undo/redo history for the draw bitmap (custom — niivue's ring has no redo).
  const drawHistory = useRef(new DrawHistory());
  const historyCb = useRef(null); // fires { canUndo, canRedo } on any change
  // Fires (no args) whenever the draw bitmap itself changes — strokes, undo/redo,
  // interpolate, morph, clear, load. A SEPARATE slot from historyCb/drawCommitCb
  // (both owned by DrawingPanel) so Dashboard can subscribe without either
  // clobbering the other. Used by the retinotopy analysis to recompute against
  // the live drawing.
  const drawChangeCb = useRef(null);
  // Pre-stroke snapshot, stashed on pointerdown and committed on draw-commit so
  // a click that doesn't paint anything creates no bogus undo entry.
  const pendingStrokeSnapshot = useRef(null);
  // Item 12: crosshairPos captured at the start of a native Pen/Cutout stroke,
  // used to freeze the other 2D planes while painting with the crosshair
  // hidden. niivue moves crosshairPos to the paint cursor mid-stroke, which
  // re-slices coronal/sagittal; when the crosshair is OFF we restore it so the
  // planes stay put (with the crosshair ON we leave niivue's move alone, so the
  // planes still follow the cursor — matching "should move if crosshair on").
  const drawFreezeCrosshairRef = useRef(null);
  // Brush radius in voxels (1..10) — drives the true-3D Brush/erase sphere
  // radius now (item 66/69 redesign); no longer affects Pen/Eraser.
  const brushRadiusRef = useRef(1);
  // Which left-click tool is selected in the Draw panel: "pen" | "brush" |
  // "eraser" | "cutout" (item 70 restructure). Pen/Cutout are native
  // single-voxel NiiVue painting (interpolate-eligible); Brush/Eraser are
  // true-3D sphere tools driven entirely by our own pointer pipeline below,
  // which must never let niivue's native pen pipeline run concurrently — see
  // the capture-phase blocker in the setup effect.
  const toolModeRef = useRef("pen");
  // Brush painting / erase mode: "3D" (true-3D sphere stamp) | "2D" (flat disc
  // stamp on the current 2D slice). Overall default is "2D"; Dashboard
  // switches it automatically when sliceType CHANGES (multiplanar/asymmetric
  // -> 3D, single-slice -> 2D), and DrawingPanel's toggle can override it.
  const brushModeRef = useRef("2D");
  // isTrue3DTool is assembled below (lib/viewer/pointerMath.js) once ctxRef exists.
  // Right-drag behaviour toggle: "zoom" (default, our own custom drag-zoom) |
  // "windowing" | "pan" (both handled natively by NiiVue once mouseEventConfig
  // .rightButton is set — see setDragMode). Left-click is ALWAYS crosshair
  // (when not drawing) regardless of this — this toggle only ever affects the
  // right button now. Read by handleRightDown/Move in the setup effect.
  const rightDragModeRef = useRef("zoom");

  // Snapshot the current draw bitmap onto the undo stack (used before every
  // programmatic mutation: morph, interpolate, clear). No-op if nothing to snap.
  const snapshotForUndo = (label) => {
    const nv = nvRef.current;
    if (!nv?.drawBitmap) return;
    drawHistory.current.push(rleEncode(nv.drawBitmap), label);
  };
  const emitHistory = () => {
    historyCb.current?.({
      canUndo: drawHistory.current.canUndo,
      canRedo: drawHistory.current.canRedo,
      undoLabel: drawHistory.current.undoLabel,
      redoLabel: drawHistory.current.redoLabel,
    });
    // Every path that mutates the draw bitmap already calls emitHistory (stroke
    // commit, undo/redo, interpolate, morph, clear, loadDrawingFromVolume), so
    // this is the one place that catches them all. A couple of callers invoke it
    // with nothing actually changed (setHistoryCallback's initial push) — the
    // subscriber must tolerate a redundant notification rather than assume one
    // fire means one edit.
    drawChangeCb.current?.();
  };

  // Reset the 3D-render overlay texture to blank. NiiVue only (re)allocates the
  // overlay 3D texture in refreshLayers when layer===1 (i.e. when at least one
  // overlay volume exists); when the LAST overlay is removed, updateGLVolume only
  // processes the base (layer 0) and never clears the stale overlay texture, so
  // the 3D render keeps compositing the removed overlay — a "ghost" that the 2D
  // slices don't show. This mirrors what NiiVue.init() does (rgbaTex(..., true)
  // zero-fills) and must be followed by updateGLVolume()/drawScene() so any
  // remaining overlays re-composite into the fresh texture. gl.TEXTURE2 is
  // NiiVue's TEXTURE2_OVERLAY_VOL unit.
  const resetOverlayTexture = () => {
    const nv = nvRef.current;
    if (!nv?.gl || typeof nv.rgbaTex !== "function") return;
    try {
      nv.overlayTexture = nv.rgbaTex(nv.overlayTexture, nv.gl.TEXTURE2, [2, 2, 2, 2], true);
      nv.overlayTextureID = nv.overlayTexture;
    } catch (_e) { /* best-effort */ }
  };

  // applyZoomFactor / resetAllZoom are assembled below (lib/viewer/zoomMath.js)
  // once ctxRef and setSingleFillZoom exist.

  // SMALL-FIXES (item 2 investigation): a lastDraws entry can go stale
  // without ever being removed from lastDraws itself — drawUndo/drawRedo
  // (drawingApi.js) restore an older/newer bitmap WHOLESALE and never touch
  // lastDraws, and a later erase can clear what a drawn entry pointed at.
  // Either way, an entry can end up
  // claiming a slice is "drawn" when the LIVE bitmap now disagrees.
  // interpolateSlices() already detects an empty mask and rejects the pair
  // as "disconnected", but by then it's too late: the gap is silently
  // skipped AND the phantom entry keeps poisoning the GENUINE gap on its
  // other side too, since it's still used as an anchor. Checked here against
  // the live bitmap, using the same in-plane geometry interpolateSlices
  // itself uses (planeGeom/extractSliceMask, exported from drawInterpolate.js
  // for exactly this).
  function entryStillValid(nv, entry) {
    const dims = nv?.back?.dims;
    const nx = dims?.[1], ny = dims?.[2], nz = dims?.[3];
    if (!nv || !nx || !ny || !nz || !nv.drawBitmap) return false;
    const geom = planeGeom(entry.axCorSag, nx, ny, nz);
    if ((entry.tool || "pen") === "cutout") {
      // A void entry's "shape" is the erased footprint captured at commit
      // time (computeErasedFootprint) — erased voxels read as plain 0,
      // indistinguishable from untouched background, so the bitmap can't be
      // read back for this the way a Pen shape can. Still valid as long as
      // AT LEAST ONE footprint voxel is still actually 0 in the live bitmap;
      // if undo/redo restored real content there, the erase itself no
      // longer holds and this entry can't be trusted as a void anchor.
      if (!entry.footprint) return false;
      const { w, h, at } = geom;
      for (let v = 0; v < h; v++) {
        for (let u = 0; u < w; u++) {
          if (entry.footprint[u + w * v] && nv.drawBitmap[at(u, v, entry.slice)] === 0) return true;
        }
      }
      return false;
    }
    return extractSliceMask(nv.drawBitmap, geom, entry.slice).some(Boolean);
  }

  // The two most-recent DISTINCT slices sharing the latest STILL-VALID
  // stroke's orientation AND tool ("pen" or "cutout" — item 70), or null if
  // fewer than two exist. Interpolation only makes sense between two
  // parallel slices of the same view drawn with the same tool: Pen fills a
  // label, Cutout carves a void, and the two must not be mixed (a Pen shape
  // and a Cutout footprint aren't comparable).
  function interpolatablePair() {
    const nv = nvRef.current;
    const hist = lastDraws.current;
    if (hist.length < 2) return null;
    // Walk back past any trailing stale entries (undone/erased since being
    // recorded) so "the latest stroke" means the latest one that's actually
    // still there.
    let end = hist.length - 1;
    while (end >= 0 && !entryStillValid(nv, hist[end])) end--;
    if (end < 1) return null;
    const axCorSag = hist[end].axCorSag;
    const latest = hist[end].tool || "pen";
    // The latest stroke's kind first; if it has only one slice so far (say,
    // one erase after drawing several slices), the other kind still works.
    let tool = latest;
    let seen = [];
    for (const kind of [latest, latest === "cutout" ? "pen" : "cutout"]) {
      seen = [];
      for (let i = end; i >= 0 && seen.length < 2; i--) {
        const d = hist[i];
        if (d.axCorSag !== axCorSag) continue;
        if ((d.tool || "pen") !== kind) continue;
        if (!entryStillValid(nv, d)) continue;
        if (seen.some((s) => s.slice === d.slice)) continue;
        seen.push(d);
      }
      if (seen.length >= 2) { tool = kind; break; }
    }
    if (seen.length < 2) return null;
    return {
      axCorSag,
      tool,
      sliceA: seen[0].slice,
      sliceB: seen[1].slice,
      label: seen[0].label,
      footprintA: tool === "cutout" ? seen[0].footprint : null,
      footprintB: tool === "cutout" ? seen[1].footprint : null,
    };
  }

  // One entry per distinct slice index for a given orientation (0 axial /
  // 1 coronal / 2 sagittal) and kind ("pen" = drawn, "cutout" = erased),
  // most recent wins per slice, sorted ascending by slice. Feeds
  // "Interpolate All" (item 62/70), which fills between drawn slices and
  // carves between erased ones as two separate passes. Self-heals lastDraws in place: any entry for THIS orientation
  // that's gone stale (see entryStillValid) is dropped from lastDraws itself,
  // not just from this result, so later calls don't keep re-discovering it.
  function distinctSliceEntriesForOrientation(axCorSag, tool = "pen") {
    const nv = nvRef.current;
    const kept = [];
    let dropped = false;
    for (const d of lastDraws.current) {
      if (d.axCorSag === axCorSag && !entryStillValid(nv, d)) { dropped = true; continue; }
      kept.push(d);
    }
    if (dropped) lastDraws.current = kept;
    const bySlice = new Map();
    for (const d of kept) {
      if (d.axCorSag !== axCorSag) continue;
      if ((d.tool || "pen") !== tool) continue;
      bySlice.set(d.slice, d); // lastDraws is chronological — later writes win
    }
    return [...bySlice.values()].sort((a, b) => a.slice - b.slice);
  }

  // Auto = the most recent DRAWN (Pen/Cutout) stroke's orientation that's
  // still actually present in the live bitmap — NOT the app's last-clicked
  // tile (activeOrientationRef). A plain click/scroll that only moves the
  // crosshair (nv.onLocationChange -> Dashboard's handleLocationChange ->
  // setActiveOrientation) used to silently retarget "Interpolate All" at
  // whichever tile was clicked last, even with zero new drawing — this was
  // the main cause of it intermittently targeting the wrong view. See
  // resolveInterpolateAllOrientation just below.
  function autoStrokeOrientation() {
    const nv = nvRef.current;
    const hist = lastDraws.current;
    for (let i = hist.length - 1; i >= 0; i--) {
      if (entryStillValid(nv, hist[i])) return hist[i].axCorSag;
    }
    return null;
  }

  // Manual override for "Interpolate All"'s target orientation (set via
  // drawingApi.js's setInterpolateAllOrientation, driven by DrawingPanel's
  // split-button dropdown) — null means Auto. Cleared by every new stroke
  // (recordDrawEntry), so a pick only lasts until you draw again. Deliberately NOT persisted to
  // localStorage/the workspace file: nothing else in the Draw panel is
  // either (tool, brush radius, pen value, opacity all reset every session),
  // and Auto is a safe, almost-always-right fallback for a fresh session
  // since it just tracks whatever gets drawn next. It DOES survive the Draw
  // section being collapsed/reopened, since this ref lives on the viewer
  // (NiivueViewer stays mounted across that), not on DrawingPanel itself.
  const interpolateAllOrientationOverrideRef = useRef(null);

  // THE single resolver for "Interpolate All"'s target orientation — used by
  // both the button (via interpolateAllDrawnSlices, drawingApi.js) and its
  // Shift+I keyboard shortcut (Dashboard.jsx), which both ultimately call
  // that same interpolateAllDrawnSlices(). One function, not two copies, so
  // the two paths can never disagree (item 3).
  function resolveInterpolateAllOrientation() {
    const override = interpolateAllOrientationOverrideRef.current;
    return (override === 0 || override === 1 || override === 2) ? override : autoStrokeOrientation();
  }

  // Pushes interpolate-eligibility ("last 2" AND "all") to the Draw panel.
  // Called after every committed stroke, whenever the app's active/last-
  // interacted orientation changes (kept for other consumers of
  // activeOrientation), and whenever the manual orientation override changes.
  const emitInterpolateState = () => {
    const autoOrientation = autoStrokeOrientation();
    const manualOrientation = interpolateAllOrientationOverrideRef.current;
    const orientation = (manualOrientation === 0 || manualOrientation === 1 || manualOrientation === 2)
      ? manualOrientation
      : autoOrientation;
    // Interpolate All has work in a view when it has two drawn slices OR two
    // erased ones.
    const hasPair = (o) => distinctSliceEntriesForOrientation(o, "pen").length >= 2
      || distinctSliceEntriesForOrientation(o, "cutout").length >= 2;
    drawCommitCb.current?.({
      canInterpolate: !!interpolatablePair(),
      canInterpolateAll: orientation != null && orientation >= 0 && orientation <= 2 && hasPair(orientation),
      // Per orientation (0 axial / 1 coronal / 2 sagittal): does it have the
      // two drawn slices Interpolate All needs? Greys out the rest of the
      // Draw panel's orientation menu.
      validOrientations: [0, 1, 2].map(hasPair),
      activeOrientation: activeOrientationRef.current,
      resolvedOrientation: orientation,
      autoOrientation,
      manualOrientation,
    });
  };

  // mmAtCanvasXY / hitTestPenTarget / rasterizeSphere / brushRadiusMM /
  // stampSphereAlongPath are assembled below (lib/viewer/pointerMath.js) once
  // ctxRef exists.

  // Tracks current sliceType prop for use inside imperative setAsymmetricLayout
  // (avoids stale closure — same pattern as onDoubleClickSliceRef).
  const sliceTypeRef = useRef(sliceType);
  React.useEffect(() => { sliceTypeRef.current = sliceType; }, [sliceType]);
  // Live mosaic strip { axis, count, gapMM, centerMM } while one is shown,
  // else null — see setMosaic in lib/viewer/layout.js.
  const mosaicRef = useRef(null);

  // Side-panel overlay state for asymmetric mode hover UX.
  const [sideLayout, setSideLayout] = useState([]);
  const [hoveredSlice, setHoveredSlice] = useState(null);
  const sideLayoutRef = useRef([]);

  // Brush/Eraser hover-radius ring (item 4): {x, y, diameterPx} in CSS px
  // relative to the canvas, or null when not applicable (wrong tool, drawing
  // not armed, or pointer over the 3D render tile).
  const [brushHover, setBrushHover] = useState(null);

  // Active-orientation tile highlight: shows which 2D view arrow-key slice
  // stepping currently targets, whenever more than one tile is visible
  // (Multi/Asymmetric layouts — single-view modes have nothing to highlight).
  const [activeTileRect, setActiveTileRect] = useState(null);
  // The highlight fades out after TILE_HIGHLIGHT_IDLE_MS of no interaction, so
  // it's visible while working in the views but gone from a Windows screenshot
  // (Win+Shift+S / Snipping Tool capture this DOM overlay; the in-app
  // screenshot never includes it, since that reads the GL canvas only).
  // Moving the crosshair or switching the active view brings it back.
  // pokeTileHighlight only touches a state setter and a ref, both stable, so
  // it stays correct inside nv.onLocationChange's mount-time closure.
  const [tileHighlightVisible, setTileHighlightVisible] = useState(false);
  const tileHighlightTimerRef = useRef(null);
  const pokeTileHighlight = () => {
    setTileHighlightVisible(true);
    clearTimeout(tileHighlightTimerRef.current);
    tileHighlightTimerRef.current = setTimeout(() => setTileHighlightVisible(false), TILE_HIGHLIGHT_IDLE_MS);
  };
  useEffect(() => () => clearTimeout(tileHighlightTimerRef.current), []);
  const activeOrientationRef = useRef(activeOrientation);
  useEffect(() => {
    activeOrientationRef.current = activeOrientation;
    // Switching the active/last-interacted tile can change which orientation
    // "Interpolate All" targets (and whether it's currently valid) even
    // without any new drawing — keep the Draw panel's button in sync.
    emitInterpolateState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrientation]);
  const updateActiveTileHighlight = () => {
    const nv = nvRef.current;
    const orientation = activeOrientationRef.current;
    // Asymmetric mode (sideLayoutRef non-empty) has no highlight: the biggest
    // window is conceptually the target, so no per-tile border is drawn.
    if (!nv || orientation == null || !nv.customLayout?.length || sideLayoutRef.current.length) {
      setActiveTileRect(null);
      return;
    }
    const st = orientation === 0 ? SLICE_TYPE.AXIAL : orientation === 1 ? SLICE_TYPE.CORONAL : SLICE_TYPE.SAGITTAL;
    const entry = nv.customLayout.find((e) => e.sliceType === st);
    setActiveTileRect(entry ? entry.position : null);
    if (entry) pokeTileHighlight();
  };

  // Per-tile slice-index readout (e.g. "Ax 84/182") in the corner of each
  // visible 2D tile. Recomputed on every location change (crosshair move),
  // not just orientation switches, so the numbers stay live while scrolling.
  const [tileSliceInfo, setTileSliceInfo] = useState([]);
  // Mosaic strip's single side marker ({ text: "L"|"R", position }) — one
  // letter for the whole strip instead of niivue's per-tile letters. Set
  // alongside the mosaic readouts in updateTileSliceInfo, null otherwise.
  const [mosaicSide, setMosaicSide] = useState(null);
  // Drawing mode on/off — mirrored from setDrawingEnabled so the on-canvas
  // "DRAW MODE" indicator is always correct regardless of who toggles it.
  const [drawingActive, setDrawingActive] = useState(false);
  // The viewer is the SINGLE SOURCE OF TRUTH for paint mode. DrawingPanel used to
  // keep its own `enabled` mirror, which silently desynced whenever paint mode was
  // changed from outside the panel (the layer-list "Edit" button →
  // loadDrawingFromVolume turns it ON; Clear All turns it off) — the panel then read
  // "Enable Drawing" while the canvas still painted (item 51). Anything that flips
  // drawingActive now notifies the panel, so the two can't drift.
  const drawingActiveCb = useRef(null);
  useEffect(() => { drawingActiveCb.current?.(drawingActive); }, [drawingActive]);
  // Single-slice (Axial/Coronal/Sagittal) fill zoom. At 1 the whole slice is
  // shown (aspect-correct); zooming in GROWS the canvas past the viewport (which
  // is overflow-clipped) so the slice fills the window instead of sitting in a
  // letterboxed box with black bars. NiiVue's own 2D zoom stays at 1 in single
  // mode; this is the zoom instead. Multiplanar/asymmetric use NiiVue zoom.
  const [singleFillZoom, setSingleFillZoom] = useState(1);
  const singleFillZoomRef = useRef(1);
  useEffect(() => { singleFillZoomRef.current = singleFillZoom; }, [singleFillZoom]);
  // Lets zoom/orientation handlers re-run the canvas layout+resize on demand.
  const resizeCanvasRef = useRef(null);

  // ===== Shared viewer context =====
  // Groups the refs declared above into one object so the extracted viewer
  // modules take a single parameter instead of twenty-nine. Every value is a
  // useRef, so this is assembled once and stays referentially stable — no ref
  // is created, replaced, or renamed here. See lib/viewer/context.js.
  const ctxRef = useRef(null);
  if (!ctxRef.current) {
    ctxRef.current = buildViewerContext({
      canvasRef, nvRef,
      volumeMap, meshMap, hiddenLabelLayers,
      measurementMeshRef, measurementPointsRef,
      baseRef, baseFileRef,
      onDoubleClickSliceRef, onLocationChangeRef, clickToSegmentCb,
      drawStartCb, drawCommitCb, historyCb, drawingActiveCb, drawChangeCb,
      redrawRafRef, pendingVolumeUpdateRef,
      lastDraws, drawHistory, pendingStrokeSnapshot,
      brushRadiusRef, toolModeRef, brushModeRef, rightDragModeRef,
      sliceTypeRef, mosaicRef, sideLayoutRef, activeOrientationRef, interpolateAllOrientationOverrideRef,
      singleFillZoomRef, resizeCanvasRef,
    });
  }

  // Pure pointer-math and zoom helpers, bound to ctxRef.current. These return
  // the SAME local names (isTrue3DTool, applyZoomFactor, etc.) the call sites
  // below always used — only where they're defined moved into lib/viewer/,
  // not how or where they're called.
  const { isTrue3DTool, mmAtCanvasXY, hitTestPenTarget, rasterizeSphere, brushRadiusMM, stampSphereAlongPath, stamp2DCircleAlongPath } =
    createPointerMath(ctxRef.current);
  const { applyZoomFactor, resetAllZoom } = createZoomMath(ctxRef.current, { setSingleFillZoom, scheduleRedraw });

  const updateTileSliceInfo = () => {
    setMosaicSide(null); // re-set below only while a mosaic strip is showing
    const nv = nvRef.current;
    const dims = nv?.back?.dims;
    if (!nv || !dims) { setTileSliceInfo([]); return; }
    const [nx, ny, nz] = [dims[1], dims[2], dims[3]];
    let vox;
    try { vox = nv.frac2vox(nv.scene.crosshairPos); } catch (_e) { vox = null; }
    if (!vox) { setTileSliceInfo([]); return; }
    const totals = { axial: nz, coronal: ny, sagittal: nx };
    const indices = { axial: Math.round(vox[2]), coronal: Math.round(vox[1]), sagittal: Math.round(vox[0]) };
    const labels = { axial: "Ax", coronal: "Cor", sagittal: "Sag" };
    const stToOrientation = { [SLICE_TYPE.AXIAL]: "axial", [SLICE_TYPE.CORONAL]: "coronal", [SLICE_TYPE.SAGITTAL]: "sagittal" };

    if (mosaicRef.current) {
      // Mosaic strip: one readout per tile, read off niivue's own screenSlices
      // (drawMosaic records where each tile sits and which slice it sampled).
      const cw = nv.gl?.canvas?.width || 1, ch = nv.gl?.canvas?.height || 1;
      const tiles = (nv.screenSlices || []).filter((s) => stToOrientation[s.axCorSag]);
      setTileSliceInfo(tiles.map((s, i) => {
        const o = stToOrientation[s.axCorSag];
        const [x, y, w, h] = s.leftTopWidthHeight;
        const idx = Math.min(totals[o] - 1, Math.max(0, Math.floor(s.sliceFrac * totals[o])));
        return { key: `mosaic-${i}`, position: [x / cw, y / ch, w / cw, h / ch], text: `${labels[o]} ${idx + 1}/${totals[o]}` };
      }));
      // One L/R letter at the strip's left edge naming the patient side shown
      // there. Axial/coronal tiles are mirrored in radiological convention
      // (niivue's draw2DMain), so their left edge is R there and L otherwise.
      // Sagittal tiles have no L/R in-plane, but the strip itself runs in
      // ascending x — its left end is always the patient's left. Follows the
      // orientation-labels toggle, like niivue's own per-tile letters.
      if (tiles.length && nv.opts.isOrientationTextVisible) {
        const [x, y, , h] = tiles[0].leftTopWidthHeight;
        const sag = tiles[0].axCorSag === SLICE_TYPE.SAGITTAL;
        setMosaicSide({
          text: !sag && nv.opts.isRadiologicalConvention ? "R" : "L",
          position: [x / cw, y / ch, 0, h / ch],
        });
      }
      return;
    }

    let tiles = [];
    if (nv.customLayout?.length) {
      tiles = nv.customLayout
        .filter((e) => stToOrientation[e.sliceType])
        .map((e) => ({ orientation: stToOrientation[e.sliceType], position: e.position }));
    } else if (["axial", "coronal", "sagittal"].includes(sliceTypeRef.current)) {
      tiles = [{ orientation: sliceTypeRef.current, position: [0, 0, 1, 1] }];
    }
    setTileSliceInfo(
      tiles.map((t) => ({
        key: t.orientation,
        position: t.position,
        text: `${labels[t.orientation]} ${indices[t.orientation] + 1}/${totals[t.orientation]}`,
      }))
    );
  };

  useEffect(() => {
    if (!canvasRef.current) return;
    const nv = new Niivue({
      backColor: whiteBackgroundRef.current ? CANVAS_BACK.white : CANVAS_BACK.black,
      // niivue's own drag-and-drop swaps the volume behind the app's back
      // (the dashboard's names and layers never hear of it). Drops on the
      // viewer go through the app instead: Dashboard's onDropCapture →
      // useQuickOpenFile's openDroppedFiles.
      dragAndDropEnabled: false,
      crosshairColor: [0.95, 0.95, 0.95, 0.85],
      crosshairWidth: 1,
      show3Dcrosshair: true,
      isColorbar: false,
      isOrientCube: true,
      fontMinPx: 12,
      multiplanarLayout: MULTIPLANAR_TYPE.GRID,
      multiplanarShowRender: SHOW_RENDER.ALWAYS,
      multiplanarPadPixels: 6,
      // Clip tractography/mesh rendering to a thin slab around the current 2D
      // slice (NiiVue default is Infinity = whole mesh on every slice, which made
      // the optic-radiation bundle float "outside the brain" on empty slices).
      // 5 mm keeps the slab strictly within the head extent everywhere — the
      // binding case is the optic radiation's occipital end (y≈-103), only ~7.6mm
      // inside the template's posterior edge (y≈-110); a thicker slab projected
      // the posterior tract onto the empty edge slice. The 3D render is unaffected.
      meshThicknessOn2D: 5,
      isResizeCanvas: false,   // manual ResizeObserver handles this; NiiVue's own handler races with it
      colorbarHeight: 0,
      clipPlaneColor: [0, 0, 0, 0],
      sliceType: SLICE_TYPE.MULTIPLANAR,
      // The overlay at the bottom of this component is the only loading
      // indicator; niivue's own canvas text drew underneath it.
      loadingText: "",
    });

    // Right-drag zooms the 2D views. NiiVue has no 2D drag-zoom mode
    // (DRAG_MODE.pan only translates), so rightButton is set to `none` and a
    // custom pointer handler below owns right-drag zoom. leftButton.primary is
    // kept in sync by setDragMode(); centerButton pans. Must be set via
    // setMouseEventConfig() — the constructor drops the option.
    nv.setMouseEventConfig({
      leftButton: { primary: DRAG_MODE.crosshair },
      rightButton: DRAG_MODE.none,
      centerButton: DRAG_MODE.pan,
    });

    // mrview-parity tractography rendering. The tract render state is a mutable
    // ref read live inside the drawMesh3D wrapper each frame, so changing it
    // never rebuilds a buffer.
    installTractRenderer(nv, tractRenderStateRef.current);
    // installVolumeClipPass only wraps JS methods (drawScene/updateGLVolume),
    // so it is safe here, before GL exists. installCustomRenderShader is NOT:
    // it compiles GLSL and needs nv.gl plus the stock shaders, neither of
    // which exist until nv.attachToCanvas() runs further down — so it is
    // called immediately after that instead. Ordering between the two is
    // irrelevant: the clip pass only reads our shader's uniforms at DRAW
    // time, never at install time.
    installVolumeClipPass(nv);

    // Item 102 (6b): niivue's own sliceScroll3D steps the clip plane's depth
    // whenever the plane is engaged (clipPlaneDepthAziElevs[...][0] < 1.8) and
    // only zooms the render otherwise — see calculateSliceScroll3D in the
    // vendored niivue source. That meant plain scroll over the 3D render tile
    // silently dragged the clip depth (previously worked around in
    // Dashboard.jsx by swallowing render-tile wheel events, which in turn
    // killed render-tile zoom whenever the plane was OFF, the default state).
    // Override it to ALWAYS zoom and NEVER touch the clip plane — the user
    // wants scroll-to-zoom on the 3D render regardless of clip-plane state,
    // and the clip depth is now only ever changed via its own slider or the
    // az/el render-drag sync (6c/6d below). Math mirrors niivue's own zoom
    // branch exactly (±10%, clamped [0.5, 2]) so the feel is unchanged.
    nv.sliceScroll3D = (posChange = 0) => {
      if (!posChange) return;
      const cur = nv.scene.volScaleMultiplier;
      // posChange comes from niivue's own wheel handler: deltaY < 0 (scroll
      // up / away from the user) yields posChange < 0. Scroll-up = zoom IN,
      // so a NEGATIVE posChange must INCREASE volScaleMultiplier (larger
      // volScaleMultiplier -> smaller ortho frustum in calculateMvpMatrix,
      // i.e. zoomed in). Verified against niivue's calculateScrollAmount
      // (deltaY < 0 -> scrollAmount = -0.01) — flipped from the previous
      // posChange > 0 branch, which zoomed in on scroll-DOWN.
      nv.scene.volScaleMultiplier = posChange < 0
        ? Math.min(2, cur * 1.1)
        : Math.max(0.5, cur * 0.9);
      nv.drawScene();
    };

    // Register a single 0..360 circular polar-angle colormap. The merged
    // benson14_polar_angle.nii.gz stores LH cortex as 1..180 (right
    // hemifield) and RH cortex as 180..360 (left hemifield); background
    // voxels are 0 and stay transparent via cal_min=1.
    //
    //    1°  = red    (LH · UVM)
    //   90°  = yellow (LH · RHM)
    //  180°  = blue   (LVM, both hemispheres meet)
    //  270°  = cyan   (RH · LHM)
    //  360°  = red    (RH · UVM)
    try {
      const N = 256;
      const build = (stops) => {
        const R = [], G = [], B = [], A = [], I = [];
        const lo = stops[0][0];
        const hi = stops[stops.length - 1][0];
        for (let i = 0; i < N; i++) {
          const x = lo + (i / (N - 1)) * (hi - lo);
          let s0 = 0;
          while (s0 < stops.length - 2 && stops[s0 + 1][0] < x) s0++;
          const s1 = s0 + 1;
          const f = (x - stops[s0][0]) / (stops[s1][0] - stops[s0][0]);
          R.push(Math.round(stops[s0][1] * (1 - f) + stops[s1][1] * f));
          G.push(Math.round(stops[s0][2] * (1 - f) + stops[s1][2] * f));
          B.push(Math.round(stops[s0][3] * (1 - f) + stops[s1][3] * f));
          // CRITICAL: LUT[0] must be alpha=0 so that values <= cal_min and the
          // background (value=0) render as TRANSPARENT, not LUT[0] color. Niivue
          // clamps below-threshold voxels to LUT[0] and uses its alpha as-is —
          // hard-coding A=255 here causes a red flood across the entire volume
          // on coronal / sagittal / 3D render (interpolated fractional values
          // between cortex and background still land in this index).
          A.push(i <= 1 ? 0 : 255);
          I.push(i);
        }
        return { R, G, B, A, I };
      };
      nv.addColormap("polar_angle_360", build([
        [1,   255,   0,   0  ],   // LH · UVM        — red
        [45,  255, 165,   0  ],   // LH · upper-right — orange
        [90,  255, 255,   0  ],   // LH · RHM        — yellow
        [135,  60, 220,  60  ],   // LH · lower-right — green
        [180,   0,   0, 255  ],   // LVM (both)      — blue
        [225,   0, 180, 200  ],   // RH · lower-left  — teal
        [270,   0, 255, 255  ],   // RH · LHM        — cyan
        [315, 200, 100, 255  ],   // RH · upper-left  — magenta
        [360, 255,   0,   0  ],   // RH · UVM        — red (wraps)
      ]));
    } catch (_e) {}

    // Register the visfAtlas (Rosenke et al. 2020) categorical colormap
    // synchronously at niivue init so user toggles can't race the addColormap.
    try { nv.addColormap("visfAtlas", VISFATLAS_COLORMAP); } catch (_e) {}
    nvRef.current = nv;
    // isAntiAlias=false (item 93, historical — superseded, kept for the bug
    // archaeology): the now-deleted fiber-occlusion depth-ghost pass needed to
    // blitFramebuffer the default framebuffer's depth into a single-sampled
    // FBO. With isAntiAlias=null niivue resolves MSAA on for most hardware
    // (navigator.hardwareConcurrency > 6), making the default framebuffer
    // multisampled — WebGL2 forbids a depth blit from a multisampled source
    // to a single-sampled destination, so that blit had been silently failing
    // (GL_INVALID_OPERATION), and the ghost pass's captured "surface depth"
    // texture never held real data. false was kept here as the trade-off: no
    // MSAA on 3D-render mesh edges, in exchange for a working depth-aware
    // tract occlusion pass.
    // The depth blit that forced isAntiAlias=false is gone — the
    // current renderer (lib/gl/tractRenderer.js) uses depthFunc(GREATER)
    // against the default framebuffer's own depth, no FBO and no blit. Its
    // depth reads are ordinary fixed-function depth-test comparisons, not
    // readPixels, so multisampling doesn't affect it either way. Verified
    // separately that niivue's own depthPicker() (dist/index.js, the
    // mouse-crosshair depth pick) calls gl.readPixels() with no FBO bound —
    // i.e. against the default framebuffer — which browsers transparently
    // resolve for multisampled reads; only a *manual* multisampled FBO (what
    // the ghost pass used) needs an explicit blitFramebuffer resolve before
    // readPixels. So isAntiAlias=null (MSAA on where supported) is safe here.
    //
    // Pre-create the WebGL2 context ourselves so we can request a STENCIL
    // buffer, which niivue never asks for (its initGL passes only
    // {alpha, antialias}). The tract renderer needs stencil for its
    // behind-tissue pass: that pass cannot use the depth buffer for
    // first-fragment-wins rejection, because the depth buffer holds the
    // tissue depth its GREATER test depends on. Without this, every one of a
    // dense bundle's ~50 overlapping fragments composites per pixel and the
    // opacity slider saturates (measured: tract signal 7.40 at opacity 0.1 vs
    // 10.28 at 1.0 — i.e. visually dead). getContext() attributes are honoured
    // only on the FIRST call for a canvas, so this must run before
    // attachToCanvas; niivue's own getContext then returns this same context
    // and its attribute argument is ignored. antialias mirrors niivue's own
    // default rule (attachToCanvas(.., null) -> hardwareConcurrency > 6) so
    // MSAA behaviour is unchanged.
    try {
      canvasRef.current.getContext("webgl2", {
        alpha: true,
        antialias: (navigator.hardwareConcurrency || 0) > 6,
        stencil: true,
      });
    } catch (_e) { /* fall through: niivue creates it, tracts lose the far-pass dedup */ }
    nv.attachToCanvas(canvasRef.current, null);

    // MUST come after attachToCanvas: this compiles our vendored copy of
    // niivue's volume raycast shader (lib/gl/volumeShaders.js) and swaps it
    // into nv.renderShader + the three sibling variant slots. It needs both
    // nv.gl and the stock shaders, and NEITHER exists until attachToCanvas()
    // has initialised WebGL — calling it earlier throws inside compileShader
    // and takes the whole NiivueViewer component down with it.
    installCustomRenderShader(nv);
    installSliceBackgroundShader(nv);

    // No GPU (lib/viewer/softwareGL.js): the 3D view draws with coarser steps,
    // also when still, and the animated effects stay off; said once.
    const gpu = noteRenderer(nv.gl);
    if (gpu.software) {
      console.info("[viewer] software renderer:", gpu.name);
      try {
        const sh = nv.renderShader;
        if (sh?.program && sh.uniforms?.stepScale != null) {
          nv.gl.useProgram(sh.program);
          nv.gl.uniform1f(sh.uniforms.stepScale, SOFTWARE_STEP_SCALE);
        }
      } catch (_e) { /* full quality, slower */ }
      toast.info("No graphics acceleration", {
        id: "software-gl",
        description: "This computer draws the viewer without a GPU, so MRLatte keeps animations off and draws the 3D view at lower quality.",
        duration: 10000,
      });
    }

    // Let the GPU finish each layer rebuild before the next one is queued.
    // updateGLVolume rebuilds every layer's 3D texture (an 11M-voxel upload
    // plus an orientation pass per slice) — opacity, colour range, colormap,
    // adding or moving a layer all go through it. Queued faster than the driver
    // retires them (one per frame while a slider or hold-to-move bar is held),
    // the work piled up and the app froze for up to ~5.6 s at a time. Waiting
    // here costs nothing extra (the work has to finish anyway) and measured
    // flat at ~47 ms per change instead (perf-0.4.2.md).
    const updateGLVolume = nv.updateGLVolume.bind(nv);
    nv.updateGLVolume = (...args) => {
      const result = updateGLVolume(...args);
      try { nv.gl?.finish(); } catch (_e) {}
      return result;
    };
    setSliceBackgroundClip(nv, whiteBackgroundRef.current);

    nv.onLocationChange = (data) => {
      // Item 12: while a native Pen/Cutout stroke is painting AND the crosshair
      // is hidden, keep the other 2D planes frozen. niivue has just moved
      // scene.crosshairPos to the paint cursor (re-slicing coronal/sagittal);
      // restore it to where the stroke started and redraw. Both this draw and
      // niivue's own draw for this event run in the same JS turn, so the
      // browser only composites the final (frozen) frame — no flicker. The
      // transient paint-cursor location is not propagated, so the readout stays
      // put too. Only Pen/Cutout reaches here: Brush/Eraser block niivue's
      // native mouse entirely, so they never move the crosshair.
      const frozen = drawFreezeCrosshairRef.current;
      if (frozen && nv.opts?.drawingEnabled && !nv.opts?.show3Dcrosshair) {
        try {
          nv.scene.crosshairPos = frozen.slice();
          nv.drawScene();
          if (data.axCorSag != null) {
            onLocationChangeRef.current?.({ axCorSag: data.axCorSag });
          }
        } catch (_e) { /* fall through to normal handling */ }
        return;
      }
      try { onLocationChangeRef.current?.(data); } catch (_e) {}
      recomputeMeasure2D();
      updateTileSliceInfo();
      pokeTileHighlight();
    };

    // Fires for every REAL frame change — our own stepper (frameApi.setFrame),
    // niivue's own arrow-key handling, anything else — so the displayed frame
    // count can never drift from niivue's internal state.
    nv.onFrameChange = (volume, index) => {
      try { onFrameChangeRef.current?.(index | 0, Math.max(1, volume?.nFrame4D | 0)); } catch (_e) {}
    };

    // Item 104: nv.onAzimuthElevationChange is deliberately left unhooked. It
    // fires for EVERY camera rotation including niivue's own native left-drag
    // render-rotate — mirroring it into the clip-plane sliders (the 6d design)
    // is what made left-drag rotate BOTH the render and the clip plane. The
    // clip plane is now driven only by right-drag deltas (handleRightMove).

    // Commits the pending pre-stroke snapshot (see handleDrawStart) as one
    // undo step, and records which slice + orientation the stroke landed on
    // (used by the interpolate-eligibility check). Reads drawPenAxCorSag /
    // drawPenLocation, which niivue only resets to invalid at the very end of
    // its own mouseUpListener — so these are still valid whether this runs
    // from niivue's onDrawingChanged callback or from our own pointerup
    // listener below, whichever fires first (pointerup always does, since it
    // precedes the mouseup niivue's callback is driven from). Idempotent:
    // guarded by pendingStrokeSnapshot.current, so whichever caller runs
    // first "wins" and the other is a no-op — no double-commit.
    // Track one drawn slice for Interpolate (Last 2 / All). Shared by native
    // Pen/Cutout strokes (commitPendingStroke) and Brush strokes
    // (handleSphereToolUp) — both must land here, or interpolation can't see
    // them. De-duplicated by (orientation, slice) and capped; see the comment
    // at the call in commitPendingStroke for why.
    const recordDrawEntry = (entry) => {
      // A new stroke always re-targets Interpolate All at the view it was
      // drawn in: a manual orientation pick lasts only until the next stroke.
      interpolateAllOrientationOverrideRef.current = null;
      const hist = lastDraws.current;
      // One entry per slice AND kind: a slice you drew on and then erased part
      // of keeps both, so the erase can't knock the drawing out of
      // Interpolate (or the other way round).
      const kind = (entry.tool || "pen") === "cutout" ? "cutout" : "pen";
      const dupIdx = hist.findIndex((d) => d.axCorSag === entry.axCorSag && d.slice === entry.slice
        && ((d.tool || "pen") === "cutout" ? "cutout" : "pen") === kind);
      if (dupIdx !== -1) hist.splice(dupIdx, 1);
      hist.push(entry);
      if (hist.length > 400) hist.shift();
    };

    const commitPendingStroke = () => {
      if (!pendingStrokeSnapshot.current) return;
      try {
        const axCorSag = nv.drawPenAxCorSag;
        const loc = nv.drawPenLocation;
        // Native single-voxel tools only reach here (Pen or Cutout — Brush/
        // Eraser are gated out by handleDrawStart/End, see below), so
        // whichever is currently selected is what produced this stroke.
        const isCutout = toolModeRef.current === "cutout";
        if (axCorSag >= 0 && axCorSag <= 2 && loc && Number.isFinite(loc[0])) {
          const slice = axCorSag === 0 ? loc[2] : axCorSag === 1 ? loc[1] : loc[0];
          const dims = nv.back?.dims;
          const nx = dims?.[1], ny = dims?.[2], nz = dims?.[3];
          const label =
            (nx && ny && nv.drawBitmap?.[loc[0] + nx * (loc[1] + ny * loc[2])]) ||
            nv.opts.penValue || 1;
          const entry = { axCorSag, slice, label, tool: isCutout ? "cutout" : "pen" };
          // Cutout erases to 0, so the shape it carved reads as plain
          // background on the POST-stroke bitmap — diff against the
          // pre-stroke snapshot (still sitting in pendingStrokeSnapshot,
          // right before it's consumed below) to capture the erased
          // footprint while it's still knowable, for later void-carve
          // interpolation between two Cutout slices (item 70).
          if (isCutout && nx && ny && nz && nv.drawBitmap) {
            try {
              const preBitmap = rleDecode(pendingStrokeSnapshot.current);
              entry.footprint = computeErasedFootprint({
                preBitmap, postBitmap: nv.drawBitmap, dims: [nx, ny, nz], axCorSag, slice,
              });
            } catch (_e) { /* footprint capture is best-effort */ }
          }
          // SMALL-FIXES (item 2 root cause): de-duplicate by (orientation,
          // slice) — a later stroke on an already-tracked slice replaces its
          // entry in place instead of appending a second one, so repeated
          // strokes on the same slice don't burn through the cap below.
          // Was previously capped at 8 TOTAL strokes across every
          // orientation combined; any workflow drawing more than a handful
          // of slices (the exact case "Interpolate All" exists for) quietly
          // evicted the oldest slices from tracking, so
          // distinctSliceEntriesForOrientation() never saw them and
          // interpolateAllDrawnSlices() skipped gaps involving them with no
          // toast at all — the pair was never even attempted. 400 covers any
          // realistic session (more than any scan's largest voxel
          // dimension) while still bounding memory: each entry is small
          // except a Cutout's footprint mask (one slice's worth of bytes,
          // the same order of magnitude the draw bitmap itself already
          // costs per slice).
          recordDrawEntry(entry);
        }
        // Bitmap-diff guard: a stroke that started (pointerdown fired, so a
        // snapshot exists) but never actually painted anything — e.g. a
        // click-to-navigate with drawing armed but the pen landed exactly on
        // its own last position — should leave no undo entry.
        if (nv.drawBitmap && rleEncode(nv.drawBitmap) === pendingStrokeSnapshot.current) {
          pendingStrokeSnapshot.current = null;
          return;
        }
        emitInterpolateState();
        drawHistory.current.push(pendingStrokeSnapshot.current, nv.opts.penValue === 0 ? "Erase stroke" : "Pen stroke");
        pendingStrokeSnapshot.current = null;
        emitHistory();
      } catch (_e) { /* recording is best-effort */ }
    };

    // Niivue's own drawingChanged event covers drag strokes reliably. It
    // does NOT fire for a plain click (no movement) even though the click
    // does paint a voxel — a niivue quirk we work around via the pointerup
    // listener below, which commitPendingStroke's idempotency guard makes
    // safe to also trigger from here without double-committing.
    nv.onDrawingChanged = (action) => {
      if (action !== "draw") return;
      commitPendingStroke();
    };

    // Double-click on the canvas → notify Dashboard so it can swap the
    // large slot in asymmetric layout mode.
    const canvas = canvasRef.current;
    const handleDblClick = (e) => {
      if (!onDoubleClickSliceRef.current) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const px = (e.clientX - rect.left) * dpr;
      const py = (e.clientY - rect.top) * dpr;
      // Defer to the imperative-handle helper to map px→slice key.
      if (!nv?.customLayout?.length) return;
      const w = nv.gl?.canvas?.width || 1;
      const h = nv.gl?.canvas?.height || 1;
      const fx = px / w, fy = py / h;
      const sliceName = (st) =>
        st === SLICE_TYPE.AXIAL ? "axial"
        : st === SLICE_TYPE.CORONAL ? "coronal"
        : st === SLICE_TYPE.SAGITTAL ? "sagittal"
        : st === SLICE_TYPE.RENDER ? "render"
        : null;
      for (const entry of nv.customLayout) {
        const [x, y, ew, eh] = entry.position;
        if (fx >= x && fx <= x + ew && fy >= y && fy <= y + eh) {
          onDoubleClickSliceRef.current(sliceName(entry.sliceType));
          return;
        }
      }
    };
    canvas.addEventListener("dblclick", handleDblClick);

    const updateBrushHoverHelper = (e, rect) => {
      const nvD = nvDpr();
      const bx = (e.clientX - rect.left) * nvD;
      const by = (e.clientY - rect.top) * nvD;
      let overRenderTile = false;
      try { overRenderTile = nv.inRenderTile(bx, by) !== -1; } catch (_e) {}
      const mm0 = overRenderTile ? null : mmAtCanvasXY(bx, by);
      const mm1 = mm0 ? mmAtCanvasXY(bx + nvD, by) : null;
      if (mm0 && mm1) {
        const mmPerCssPx = Math.hypot(mm1[0] - mm0[0], mm1[1] - mm0[1], mm1[2] - mm0[2]) || 0.001;
        const diameterPx = (2 * brushRadiusMM()) / mmPerCssPx;
        // The ring <div> is positioned inside the OUTER wrapper (canvas can't
        // host HTML children), not the canvas itself. In multiplanar/
        // asymmetric the canvas fills that wrapper 1:1, so canvas-relative ==
        // wrapper-relative and this was a no-op. In single-slice modes
        // (layoutCanvasBox above) the canvas is a smaller box CSS-centered via
        // left:50%/top:50% + transform:translate(-50%,-50%) — offsetLeft/Top
        // report the PRE-transform position, not the actual inset, so this
        // must come from the two elements' real rendered rects instead.
        const wrapperRect = canvas.parentElement.getBoundingClientRect();
        setBrushHover({
          x: e.clientX - wrapperRect.left,
          y: e.clientY - wrapperRect.top,
          diameterPx,
        });
      } else {
        setBrushHover(null);
      }
    };

    const handleMouseMove = (e) => {
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const px = (e.clientX - rect.left) * dpr;
      const py = (e.clientY - rect.top) * dpr;

      if (sideLayoutRef.current.length) {
        const w = nv.gl?.canvas?.width || 1;
        const h = nv.gl?.canvas?.height || 1;
        const fx = px / w, fy = py / h;
        let found = null;
        for (const panel of sideLayoutRef.current) {
          const [x, y, ew, eh] = panel.position;
          if (fx >= x && fx <= x + ew && fy >= y && fy <= y + eh) { found = panel.key; break; }
        }
        setHoveredSlice(found);
        canvas.style.cursor = found ? "pointer" : "default";
      } else {
        canvas.style.cursor = "default";
      }

      // Brush/Eraser hover-radius ring (item 4): only while that tool is
      // selected and drawing is armed. Screen radius is derived by sampling
      // how many mm one on-screen pixel spans at the hovered point (rather
      // than reaching into niivue's projection internals), so it stays
      // correct across zoom/pan for whichever 2D tile the pointer is over.
      if (isTrue3DTool() && nv?.opts?.drawingEnabled) {
        updateBrushHoverHelper(e, rect);
      } else {
        setBrushHover(null);
      }

      // Measurement-point 3D hover label: project each point through the
      // current camera (calculateMvpMatrix/calculateScreenPoint — undocumented
      // public instance methods, no supported alternative exists for
      // world->screen projection) and show the nearest one within a small
      // pixel radius. Recomputed on every mousemove, including during a
      // drag-rotate, so it stays correctly positioned as the camera moves.
      const pts = measurementPointsRef.current;
      if (pts.length) {
        const renderTile = nv.screenSlices?.find((s) => s.axCorSag === SLICE_TYPE.RENDER);
        let nearest = null;
        if (renderTile) {
          const ltwh = renderTile.leftTopWidthHeight;
          const hitRadius = 24 * dpr;
          let nearestDist = hitRadius;
          try {
            const [mvpMatrix] = nv.calculateMvpMatrix(null, ltwh, nv.scene.renderAzimuth, nv.scene.renderElevation);
            for (const p of pts) {
              const sp = nv.calculateScreenPoint(p.mm, mvpMatrix, ltwh);
              const dist = Math.hypot(sp[0] - px, sp[1] - py);
              if (dist < nearestDist) {
                nearestDist = dist;
                nearest = {
                  id: p.id, label: p.label,
                  colorIdx: (p.colorIdx ?? 0) % MEASURE_NBANDS,
                  x: sp[0] / dpr, y: sp[1] / dpr,
                };
              }
            }
          } catch (_e) { /* projection is best-effort */ }
        }
        setMeasureHover(nearest);
      }
    };
    const handleMouseLeave = () => {
      setHoveredSlice(null);
      setMeasureHover(null);
      setBrushHover(null);
      canvas.style.cursor = "default";
    };
    canvas.addEventListener("mousemove", handleMouseMove);
    canvas.addEventListener("mouseleave", handleMouseLeave);

    // Draw-start: when a stroke begins on the canvas while drawing is enabled,
    // notify the panel (used to scroll the Draw Lesion controls into view).
    // Native single-voxel Pen/Cutout only — Brush/Eraser are handled entirely
    // separately below (handleSphereToolDown/Move/Up) and never touch niivue's
    // native pen pipeline (item 66/70 redesign). LEFT BUTTON ONLY: right-drag
    // has its own dedicated handlers (handleRightDown/Move/Up) that now also
    // drive niivue's native pen state (drawPenAxCorSag et al, item 70) — this
    // must not also snapshot/commit on a right-button event, or the two
    // pipelines would read/commit each other's in-progress state.
    const handleDrawStart = (e) => {
      if (e.button !== 0) return;
      if (nv?.opts?.drawingEnabled && !isTrue3DTool()) {
        try { drawStartCb.current?.(); } catch (_e) {}
        // Stash the pre-stroke bitmap; committed to the undo stack only if the
        // stroke actually paints (see onDrawingChanged).
        try {
          if (nv.drawBitmap) pendingStrokeSnapshot.current = rleEncode(nv.drawBitmap);
        } catch (_e) { /* snapshot is best-effort */ }
      }
    };
    canvas.addEventListener("pointerdown", handleDrawStart);

    // Draw-end safety net: pointerup always fires (before niivue's own
    // mouseup-driven onDrawingChanged), so this is what actually makes single
    // clicks undoable — see commitPendingStroke's comment above. Left button
    // only, same reasoning as handleDrawStart above.
    const handleDrawEnd = (e) => {
      if (e.button !== 0) return;
      if (nv?.opts?.drawingEnabled && !isTrue3DTool()) commitPendingStroke();
    };
    canvas.addEventListener("pointerup", handleDrawEnd);

    // NiiVue's own screen geometry (screenSlices[].leftTopWidthHeight,
    // inRenderTile, etc.) is scaled by nv.uiData.dpr, which this app's build
    // deliberately decouples from window.devicePixelRatio (custom canvas
    // scaling) — they can legitimately differ (e.g. 2 vs 1). Hit-testing
    // against niivue's geometry must use niivue's own dpr, not the browser's.
    // Shared by the Brush pointer handlers below and the right-drag code.
    const nvDpr = () => nv?.uiData?.dpr || window.devicePixelRatio || 1;

    // ===== Brush/Eraser — true 3D sphere, own pointer pipeline (item 66/70) ===
    // Brush (paint, labelValue = the current pen label) and Eraser (erase,
    // labelValue always 0) are both "true 3D sphere" tools sharing this exact
    // pipeline — the only difference is the label value stamped. NEITHER ever
    // touches niivue's native pen (no drawPenFillPts/isFilledPen/drawPenFilled
    // involvement) — hit-tests the canvas itself (mmAtCanvasXY) and stamps
    // true-3D spheres via rasterizeSphere, the same template the right-drag
    // code used to use before item 70 moved right-drag to a native-pen-style
    // single-voxel+fill mechanism instead (see below). A capture-phase
    // listener on the canvas's parent (registered further down) blocks
    // niivue's own native mousedown/mousemove/mouseup for left-button events
    // while either tool is selected, so its native pipeline never engages
    // concurrently (no double-paint, no stray flood-fill risk).
    // ===== Brush — true 3D sphere OR flat 2D circle, own pointer pipeline =====
    // Left-button Brush tool: 3D mode stamps a sphere along the drag path via
    // stampSphereAlongPath (same as before); 2D mode stamps a flat disc on the
    // current slice plane via stamp2DCircleAlongPath. Both modes share the same
    // pointer capture + native-pen-block logic so niivue's own pipeline is
    // always idle while this one runs. brushModeRef.current gates which stamp
    // function is called at the moment of each event.
    const sphereToolLabelValue = () => (nv.opts.penValue ?? 1);
    let sphereToolStroke = null; // { snapshot, lastMM } for 3D mode  OR  { snapshot, lastVox, axCorSag } for 2D
    const handleSphereToolDown = (e) => {
      if (e.button !== 0 || !isTrue3DTool() || !nv?.opts?.drawingEnabled) return;
      const dpr = nvDpr();
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * dpr;
      const y = (e.clientY - rect.top) * dpr;
      try { if (nv.inRenderTile(x, y) !== -1) return; } catch (_e) { /* proceed */ }
      try { drawStartCb.current?.(); } catch (_e) {}
      let snapshot = null;
      try { snapshot = nv.drawBitmap ? rleEncode(nv.drawBitmap) : null; } catch (_e) { snapshot = null; }
      // The tile + slice this stroke is drawn on, recorded for Interpolate on
      // pointer-up. Both modes stay on that one plane for the whole stroke
      // (2D locks to it; 3D spheres centre on it), so one entry per stroke.
      const hit = hitTestPenTarget(x, y);
      const plane = hit
        ? { axCorSag: hit.axCorSag, slice: hit.vox[2 - hit.axCorSag], label: sphereToolLabelValue() }
        : null;
      if (brushModeRef.current === "2D") {
        if (!hit) return;
        sphereToolStroke = { snapshot, plane, lastVox: null, axCorSag: hit.axCorSag };
        try { onLocationChangeRef.current?.({ axCorSag: hit.axCorSag }); } catch (_e) {}
        if (stamp2DCircleAlongPath(sphereToolStroke, hit.vox, brushRadiusRef.current, hit.axCorSag, sphereToolLabelValue())) {
          try { nv.refreshDrawing(true); } catch (_e) {}
        }
      } else {
        const mm = mmAtCanvasXY(x, y);
        if (!mm) return;
        sphereToolStroke = { snapshot, plane, lastMM: null };
        if (stampSphereAlongPath(sphereToolStroke, mm, brushRadiusMM(), sphereToolLabelValue())) {
          try { nv.refreshDrawing(true); } catch (_e) {}
        }
      }
      updateBrushHoverHelper(e, rect);
      try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
      e.preventDefault();
    };
    const handleSphereToolMove = (e) => {
      if (!sphereToolStroke) return;
      if (!(e.buttons & 1)) return; // left button must be held
      const dpr = nvDpr();
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * dpr;
      const y = (e.clientY - rect.top) * dpr;
      if (brushModeRef.current === "2D") {
        const hit = hitTestPenTarget(x, y, sphereToolStroke.axCorSag);
        if (!hit) return;
        if (stamp2DCircleAlongPath(sphereToolStroke, hit.vox, brushRadiusRef.current, sphereToolStroke.axCorSag, sphereToolLabelValue())) {
          try { nv.refreshDrawing(true); } catch (_e) {}
        }
      } else {
        const mm = mmAtCanvasXY(x, y);
        if (!mm) return;
        if (stampSphereAlongPath(sphereToolStroke, mm, brushRadiusMM(), sphereToolLabelValue())) {
          try { nv.refreshDrawing(true); } catch (_e) {}
        }
      }
      // Item 5: keep the hover-radius ring moving during a drag stroke.
      updateBrushHoverHelper(e, rect);
    };
    const handleSphereToolUp = () => {
      if (!sphereToolStroke) return;
      const { snapshot, plane } = sphereToolStroke;
      sphereToolStroke = null;
      try {
        if (snapshot && nv.drawBitmap && rleEncode(nv.drawBitmap) !== snapshot) {
          drawHistory.current.push(snapshot, "Brush stroke"); // one undo entry for the whole stroke
          emitHistory();
          // Brush strokes used to be invisible to Interpolate: only native
          // Pen/Cutout strokes were recorded, so drawing with the Brush and
          // pressing Interpolate All always said "draw at least two slices".
          // A painted Brush stroke fills a label on its slice exactly like a
          // Pen shape does, so it's recorded as one.
          if (plane && plane.label > 0) {
            recordDrawEntry({ axCorSag: plane.axCorSag, slice: plane.slice, label: plane.label, tool: "pen" });
            emitInterpolateState();
          }
        }
      } catch (_e) { /* undo bookkeeping is best-effort */ }
    };
    canvas.addEventListener("pointerdown", handleSphereToolDown);
    canvas.addEventListener("pointermove", handleSphereToolMove);
    canvas.addEventListener("pointerup", handleSphereToolUp);
    canvas.addEventListener("pointercancel", handleSphereToolUp);

    // Block niivue's own native mousedown/mousemove/mouseup for left-button
    // events while Brush/Eraser is selected, so its native pen pipeline never
    // runs concurrently with our own sphere stamping above (same capture-phase
    // technique as the wheel-swallow fix — SMALL-FIXES Group C — registered on
    // an ANCESTOR of the canvas so it reliably runs before niivue's own
    // bubble-phase listeners bound directly to the canvas). Exempts the render
    // tile (left-drag there should still rotate the 3D view) and only
    // intervenes while paint mode is actually on, so normal crosshair-click
    // navigation is untouched whenever drawing is disabled.
    const sphereToolWrap = canvas.parentElement;
    const blockNativeSphereToolMouse = (e) => {
      if (!nv?.opts?.drawingEnabled || !isTrue3DTool()) return;
      const isDown = e.type === "mousedown", isUp = e.type === "mouseup";
      const leftInvolved = isDown || isUp ? e.button === 0 : (e.buttons & 1) !== 0;
      if (!leftInvolved) return;
      const dpr = nvDpr();
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * dpr;
      const y = (e.clientY - rect.top) * dpr;
      try { if (nv.inRenderTile(x, y) !== -1) return; } catch (_e) { /* proceed */ }
      e.stopPropagation();
      e.preventDefault();
    };
    sphereToolWrap?.addEventListener("mousedown", blockNativeSphereToolMouse, true);
    sphereToolWrap?.addEventListener("mousemove", blockNativeSphereToolMouse, true);
    sphereToolWrap?.addEventListener("mouseup", blockNativeSphereToolMouse, true);

    // Item 12: snapshot the crosshair at the START of a native Pen/Cutout
    // stroke (before niivue's own listener moves it), so onLocationChange can
    // restore it and keep the coronal/sagittal planes frozen while painting
    // with the crosshair hidden. Capture-phase pointerdown runs before niivue's
    // own canvas listeners. Only Pen/Cutout: Brush/Eraser (isTrue3DTool) block
    // niivue's native mouse and never move the crosshair. Not the render tile.
    const snapshotDrawFreeze = (e) => {
      drawFreezeCrosshairRef.current = null;
      if (!nv?.opts?.drawingEnabled || nv.opts?.show3Dcrosshair) return; // only when drawing + crosshair off
      if (isTrue3DTool() || e.button !== 0) return;
      try {
        const dpr = nvDpr();
        const rect = canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * dpr;
        const y = (e.clientY - rect.top) * dpr;
        if (nv.inRenderTile(x, y) !== -1) return;   // drawing doesn't apply on the 3D tile
        drawFreezeCrosshairRef.current = nv.scene?.crosshairPos?.slice() || null;
      } catch (_e) { drawFreezeCrosshairRef.current = null; }
    };
    const clearDrawFreeze = () => { drawFreezeCrosshairRef.current = null; };
    canvas.addEventListener("pointerdown", snapshotDrawFreeze, true);
    window.addEventListener("pointerup", clearDrawFreeze, true);
    window.addEventListener("pointercancel", clearDrawFreeze, true);

    // ===== Right-drag = zoom (2D views), default right-drag mode =====
    // NiiVue has no 2D drag-zoom mode, so we implement it: right-button drag
    // vertically scales pan2Dxyzmm[3] via applyZoomFactor — no pan anchor, same
    // as zoom2D (Ctrl+scroll), so both zoom paths center identically. Only
    // active while the right-drag toggle (rightDragModeRef) is "zoom"; for
    // "windowing"/"pan" this backs off and NiiVue's own native right-button
    // handling (configured via mouseEventConfig.rightButton in setDragMode)
    // takes over. rightButton defaults to DRAG_MODE.none in the constructor.
    let rightZoom = null; // { lastY } while a right-drag is in progress
    const suppressContextMenu = (e) => e.preventDefault();
    canvas.addEventListener("contextmenu", suppressContextMenu);

    const applyDragZoom = (dyPixels) => {
      // Drag up (dy < 0) zooms in, drag down zooms out. Exponential for a
      // smooth, scale-independent feel. Routes through applyZoomFactor with NO
      // anchor — matching zoom2D (the Ctrl+scroll zoom) exactly, so right-drag
      // zoom and Ctrl+scroll zoom center/scale the view identically. (Used to
      // pass a crosshair-mm anchor here, which re-centered the pan differently
      // from the wheel path — the two zooms disagreed on where "center" was.)
      applyZoomFactor(Math.exp(-dyPixels * 0.005));
    };

    // Right-drag = erase, but ONLY while paint mode is active (item 69) —
    // right-drag stays zoom everywhere else, no modifier key needed (zoom is
    // still reachable via the scroll wheel while drawing). ITEM 70: no longer
    // a true-3D sphere stamp — right-drag now erases the SAME way Cutout does:
    // a single-voxel path drawn live along the drag (niivue's own drawPt/
    // drawPenLine, so it looks and behaves identically to a native pen
    // stroke), then the enclosed loop is flood-filled to 0 on release via
    // niivue's own drawPenFilled() — literally the same native isFilledPen
    // machinery Cutout drives, just fed by our own hit-testing
    // (hitTestPenTarget) instead of niivue's internal mouse listeners, since
    // niivue's own pipeline never runs for a right-button drag. This is
    // independent of whichever left-click tool is currently selected, exactly
    // like the previous sphere-stamp version was. Deliberately does NOT touch
    // nv.drawPenLocation (native left-pen's own "stroke in progress" marker)
    // and always restores nv.drawPenAxCorSag/opts.penValue/drawPenFillPts to
    // their pre-drag values afterward, so it can't corrupt a native left
    // stroke's state — the two are mutually exclusive in practice (one mouse,
    // one button at a time). Tracked separately from lastDraws/the
    // interpolate-eligibility history as a drawn slice; a finished erase on
    // one slice IS recorded, as an erased slice (recordEraseEntry below).
    let rightErase = null; // { axCorSag, slice, prevVox, fillPts, snapshot, savedAxCorSag } mid-drag
    // A finished erase on ONE slice is recorded for Interpolate as a "cutout"
    // entry holding the shape it erased, so erasing on two slices and pressing
    // Interpolate carves the same shape through the slices between them (the
    // void-carve that used to belong to the old Cutout tool).
    const recordEraseEntry = (saved, snapshot) => {
      try {
        const dims = nv.back?.dims;
        const nx = dims?.[1], ny = dims?.[2], nz = dims?.[3];
        if (!nx || !ny || !nz || !(saved.axCorSag >= 0 && saved.axCorSag <= 2) || !Number.isFinite(saved.slice)) return;
        const footprint = computeErasedFootprint({
          preBitmap: rleDecode(snapshot), postBitmap: nv.drawBitmap,
          dims: [nx, ny, nz], axCorSag: saved.axCorSag, slice: saved.slice,
        });
        if (!footprint.some(Boolean)) return;
        recordDrawEntry({ axCorSag: saved.axCorSag, slice: saved.slice, label: nv.opts.penValue || 1, tool: "cutout", footprint });
        emitInterpolateState();
      } catch (_e) { /* interpolate bookkeeping is best-effort */ }
    };
    // Item 102 (6c) / item 104: right-drag over the 3D render tile rotates the
    // CLIP PLANE only (never the render camera — that stays niivue's native
    // left-drag), regardless of the right-drag mode toggle (zoom/windowing/
    // pan), which only governs 2D-tile right-drag below. With the clip plane
    // disabled the drag is still swallowed but does nothing at all.
    // { lastX, lastY, live } while such a drag is in progress; live=false
    // means "clip plane off, swallow only".
    let clipRotate = null;
    // Right-drag windowing of the base (lib/windowDrag.js), handled here
    // rather than by NiiVue's native windowing, whose fixed one-unit steps
    // suit no real scan. { x0, y0, startLo, startHi, gmin, gmax } mid-drag.
    let rightWindow = null;
    const emitWindow = (phase, e, r) => {
      if (!rightWindow) return;
      const { startLo, startHi, gmin, gmax } = rightWindow;
      const cur = r || { lo: startLo, hi: startHi, level: (startLo + startHi) / 2, width: startHi - startLo };
      try {
        onWindowDragRef.current?.({
          phase, ...cur, gmin, gmax,
          startLevel: (startLo + startHi) / 2, startWidth: startHi - startLo,
          clientX: e.clientX, clientY: e.clientY, fine: !!e.shiftKey,
        });
      } catch (_e) {}
    };
    const RIGHT_DRAG_MODE_MAP = { zoom: DRAG_MODE.none, windowing: DRAG_MODE.none, pan: DRAG_MODE.pan };
    const handleRightDown = (e) => {
      if (e.button !== 2) return;
      const dpr = nvDpr();
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * dpr;
      const y = (e.clientY - rect.top) * dpr;
      let inRender = false;
      try { inRender = nv.inRenderTile(x, y) !== -1; } catch (_e) { inRender = false; }
      if (inRender) {
        // Neutralize niivue's OWN native right-button handling for the
        // duration of this drag — otherwise a "windowing"/"pan" toggle
        // setting (which hands the right button to niivue's native drag
        // handling for 2D tiles) would also react to this same drag.
        // Restored in handleRightUp from the CURRENT toggle value (not a
        // snapshot), so a toggle change mid-drag still lands correctly.
        if (nv.opts?.mouseEventConfig) nv.opts.mouseEventConfig.rightButton = DRAG_MODE.none;
        clipRotate = { lastX: e.clientX, lastY: e.clientY, live: !!clipEnabledRef.current };
        try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
        e.preventDefault();
        return;
      }
      // Right-drag erase — only while drawing is active. Erase behaviour now
      // depends on the current left-click tool and brush mode:
      //   pen → 2D cutout (native drawPt/drawPenLine path, same as before)
      //   brush + 3D → true-3D sphere erase (sphere stamp along path, label=0)
      //   brush + 2D → flat 2D circle erase (disc stamp along path, label=0)
      if (nv?.opts?.drawingEnabled) {
        if (toolModeRef.current === "brush" && brushModeRef.current === "3D") {
          // 3D sphere erase: mirror of handleSphereToolDown but labelValue=0.
          let overRenderTile = false;
          try { overRenderTile = nv.inRenderTile(x, y) !== -1; } catch (_e) {}
          if (overRenderTile) return;
          const mm = mmAtCanvasXY(x, y);
          if (!mm) return;
          let snapshot = null;
          try { snapshot = nv.drawBitmap ? rleEncode(nv.drawBitmap) : null; } catch (_e) { snapshot = null; }
          rightErase = { mode: "sphere3D", snapshot, lastMM: null };
          if (stampSphereAlongPath(rightErase, mm, brushRadiusMM(), 0)) {
            try { nv.refreshDrawing(true); } catch (_e) {}
          }
          updateBrushHoverHelper(e, rect);
          try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
          e.preventDefault();
          return;
        }
        if (toolModeRef.current === "brush" && brushModeRef.current === "2D") {
          // 2D circle erase: mirror of handleSphereToolDown 2D-mode but labelValue=0.
          const hit = hitTestPenTarget(x, y);
          if (!hit) return;
          let snapshot = null;
          try { snapshot = nv.drawBitmap ? rleEncode(nv.drawBitmap) : null; } catch (_e) { snapshot = null; }
          rightErase = { mode: "circle2D", snapshot, lastVox: null, axCorSag: hit.axCorSag, slice: hit.vox[2 - hit.axCorSag] };
          if (stamp2DCircleAlongPath(rightErase, hit.vox, brushRadiusRef.current, hit.axCorSag, 0)) {
            try { nv.refreshDrawing(true); } catch (_e) {}
          }
          updateBrushHoverHelper(e, rect);
          try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
          e.preventDefault();
          return;
        }
        // pen tool (or default): 2D cutout — native drawPt/drawPenLine path.
        const hit = hitTestPenTarget(x, y);
        if (!hit) return;
        let snapshot = null;
        try { snapshot = nv.drawBitmap ? rleEncode(nv.drawBitmap) : null; } catch (_e) { snapshot = null; }
        rightErase = {
          mode: "pen",
          axCorSag: hit.axCorSag,
          slice: hit.vox[2 - hit.axCorSag],
          prevVox: hit.vox,
          fillPts: [hit.vox],
          snapshot,
          savedAxCorSag: nv.drawPenAxCorSag,
        };
        try {
          nv.drawPenAxCorSag = hit.axCorSag;
          nv.drawPt(hit.vox[0], hit.vox[1], hit.vox[2], 0);
          nv.refreshDrawing(true);
        } catch (_e) { /* draw is best-effort */ }
        try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
        e.preventDefault();
        return;
      }
      // Right-drag mode toggle (top-right UI): "windowing" is ours (below);
      // "pan" hands the right button to NiiVue's own native drag handling
      // (configured via mouseEventConfig.rightButton in setDragMode) — back
      // off entirely, no preventDefault/capture, so NiiVue drives it.
      if (rightDragModeRef.current === "windowing") {
        const v = nv.volumes?.[0];
        if (!v || !Number.isFinite(v.cal_min) || !Number.isFinite(v.cal_max)) return;
        rightWindow = {
          x0: e.clientX, y0: e.clientY, startLo: v.cal_min, startHi: v.cal_max,
          gmin: Number.isFinite(v.global_min) ? v.global_min : v.cal_min,
          gmax: Number.isFinite(v.global_max) ? v.global_max : v.cal_max,
        };
        emitWindow("start", e);
        try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
        e.preventDefault();
        return;
      }
      if (rightDragModeRef.current !== "zoom") return;
      rightZoom = { lastY: e.clientY };
      try { canvas.setPointerCapture?.(e.pointerId); } catch (_e) {}
      e.preventDefault();
    };
    const handleRightMove = (e) => {
      if (clipRotate) {
        const dx = e.clientX - clipRotate.lastX;
        const dy = e.clientY - clipRotate.lastY;
        clipRotate.lastX = e.clientX;
        clipRotate.lastY = e.clientY;
        // 1px = 1°, same feel as niivue's own calculateDragRotation. Emitted
        // as a delta; Dashboard owns the wrapping and the authoritative value.
        // The vertical axis is INVERTED relative to screen coordinates: drag up
        // raises the elevation, drag down lowers it (screen y grows downward,
        // so that is -dy). Requested explicitly — it reads as "pull the plane
        // up" rather than niivue's camera-drag convention.
        if (clipRotate.live && (dx || dy)) {
          try { onClipRotateDeltaRef.current?.(dx, -dy); } catch (_e) {}
        }
        return;
      }
      if (rightErase) {
        const dpr = nvDpr();
        const rect = canvas.getBoundingClientRect();
        const x = (e.clientX - rect.left) * dpr;
        const y = (e.clientY - rect.top) * dpr;
        if (rightErase.mode === "sphere3D") {
          const mm = mmAtCanvasXY(x, y);
          if (mm && stampSphereAlongPath(rightErase, mm, brushRadiusMM(), 0)) {
            try { nv.refreshDrawing(true); } catch (_e) {}
          }
        } else if (rightErase.mode === "circle2D") {
          const hit = hitTestPenTarget(x, y, rightErase.axCorSag);
          if (hit && stamp2DCircleAlongPath(rightErase, hit.vox, brushRadiusRef.current, rightErase.axCorSag, 0)) {
            try { nv.refreshDrawing(true); } catch (_e) {}
          }
        } else {
          // pen / default: native drawPenLine path
          const hit = hitTestPenTarget(x, y, rightErase.axCorSag);
          if (hit) {
            const pt = hit.vox;
            const prev = rightErase.prevVox;
            if (pt[0] !== prev[0] || pt[1] !== prev[1] || pt[2] !== prev[2]) {
              try {
                nv.drawPenAxCorSag = rightErase.axCorSag;
                nv.drawPenLine(pt, prev, 0);
                nv.refreshDrawing(true);
              } catch (_e) { /* draw is best-effort */ }
              rightErase.fillPts.push(pt);
              rightErase.prevVox = pt;
            }
          }
        }

        // Live-update the hover ring during a right-drag if using a true-3D tool
        // (Brush/Eraser), because pointermove fires while capture is held, but
        // mousemove does not, so the ring would freeze. Pen/Cutout don't use
        // the radius ring.
        if (rightErase.mode === "sphere3D" || rightErase.mode === "circle2D") {
          updateBrushHoverHelper(e, rect);
        }
        return;
      }
      if (rightWindow) {
        const r = windowFromDrag({
          ...rightWindow, dx: e.clientX - rightWindow.x0, dy: e.clientY - rightWindow.y0, fine: e.shiftKey,
        });
        const v = nv.volumes?.[0];
        if (v) {
          v.cal_min = r.lo;
          v.cal_max = r.hi;
          scheduleRedraw(true); // one texture update per frame, however fast the pointer
        }
        emitWindow("move", e, r);
        return;
      }
      if (!rightZoom) return;
      const dy = e.clientY - rightZoom.lastY;
      rightZoom.lastY = e.clientY;
      if (dy) applyDragZoom(dy);
    };
    const handleRightUp = (e) => {
      if (rightWindow) {
        const v = nv.volumes?.[0];
        emitWindow("end", e, v ? { lo: v.cal_min, hi: v.cal_max, level: (v.cal_min + v.cal_max) / 2, width: v.cal_max - v.cal_min } : null);
        rightWindow = null;
        return;
      }
      if (clipRotate) {
        clipRotate = null;
        // Restore the right-button config to whatever the toggle currently
        // says (not a pre-drag snapshot — see handleRightDown's comment).
        if (nv.opts?.mouseEventConfig) {
          nv.opts.mouseEventConfig.rightButton =
            RIGHT_DRAG_MODE_MAP[rightDragModeRef.current] ?? DRAG_MODE.none;
        }
        return;
      }
      if (rightErase) {
        const saved = rightErase;
        const { mode, snapshot } = saved;
        rightErase = null;
        if (mode === "sphere3D" || mode === "circle2D") {
          // Sphere and 2D circle erase: push an undo entry if the bitmap
          // changed. A 2D erase is also recorded for Interpolate (a sphere
          // erase spans several slices, so it isn't).
          try {
            if (snapshot && nv.drawBitmap && rleEncode(nv.drawBitmap) !== snapshot) {
              drawHistory.current.push(snapshot, "Erase");
              if (mode === "circle2D") recordEraseEntry(saved, snapshot);
              emitHistory();
            }
            try { nv.refreshDrawing(true); } catch (_e) {}
          } catch (_e) {}
          return;
        }
        // pen mode: flood-fill the enclosed loop to 0 on release.
        const { axCorSag, fillPts, savedAxCorSag } = saved;
        try {
          if (fillPts && fillPts.length >= 2) {
            const savedFillPts = nv.drawPenFillPts;
            const savedPenValue = nv.opts.penValue;
            const savedOnDrawingChanged = nv.onDrawingChanged;
            nv.onDrawingChanged = () => {};
            nv.drawPenAxCorSag = axCorSag;
            nv.drawPenFillPts = fillPts;
            nv.opts.penValue = 0;
            try { nv.drawPenFilled(); } finally {
              nv.onDrawingChanged = savedOnDrawingChanged;
              nv.drawPenFillPts = savedFillPts;
              nv.opts.penValue = savedPenValue;
            }
          }
          if (savedAxCorSag !== undefined) nv.drawPenAxCorSag = savedAxCorSag;
          if (snapshot && nv.drawBitmap && rleEncode(nv.drawBitmap) !== snapshot) {
            drawHistory.current.push(snapshot, "Erase");
            recordEraseEntry(saved, snapshot);
            emitHistory();
          }
          try { nv.refreshDrawing(true); } catch (_e) {}
        } catch (_e) {}
        return;
      }
      rightZoom = null;
    };
    canvas.addEventListener("pointerdown", handleRightDown);
    canvas.addEventListener("pointermove", handleRightMove);
    canvas.addEventListener("pointerup", handleRightUp);
    canvas.addEventListener("pointercancel", handleRightUp);

    // A quick-opened base (Explorer double-click, mrlatte:// link) arrives as
    // a blob: URL, which has no file extension — niivue then can't tell the
    // format and throws (`undefined.toUpperCase()`). Pass the real file name
    // so it can. Only for blob: URLs: the bundled template's display name
    // ("MNI152 Template") has no extension and would break its own load.
    // No URL (NO_BASE in lib/atlasConfig.js — the template was removed): start
    // empty; a scan loaded later goes through replaceBaseVolume as usual.
    (baseVolume.url ? nv.loadVolumes([{
      url: baseVolume.url,
      ...(String(baseVolume.url).startsWith("blob:") ? { name: baseVolume.name } : {}),
      colormap: baseVolume.colormap,
      opacity: baseVolume.opacity,
    }]) : Promise.resolve())
      .then(() => {
        nv.setClipPlane([2, 0, 0]);
        // tag the base volume and force its colorbar OFF (niivue defaults
        // colorbarVisible=true on every volume — leaving the base on causes
        // toggles for overlays to misbehave because the global isColorbar
        // is derived from .some(colorbarVisible)).
        if (nv.volumes[0]) {
          try { nv.volumes[0].name = baseVolume.id; } catch (_e) {}
          try { nv.volumes[0].colorbarVisible = false; } catch (_e) {}
          volumeMap.current.set(baseVolume.id, nv.volumes[0]);
          // Same degenerate-affine guard replaceBaseVolume applies on a later
          // swap (lib/viewer/volumeApi.js) — this is the FIRST load, which
          // used to always be the well-formed MNI152 template and never
          // needed it, but can now also be a quick-opened user file.
          if (correctDegenerateAffineIfNeeded(nv.volumes[0])) {
            nv.updateGLVolume();
            toast.info("Centered automatically", {
              description: "This file had no spatial position info in its header.",
            });
          }
          // A 4D volume loaded via THIS path (nv.loadVolumes, the viewer's
          // first-ever load) can land on a non-zero frame4D — observed
          // landing partway through the series instead of frame 0, unlike
          // the same file loaded later via replaceBaseVolume/addVolumeFromUrl
          // (lib/viewer/volumeApi.js), which always starts at frame 0. Force
          // it explicitly so quick-opening a 4D file has a deterministic,
          // correct starting frame regardless of that discrepancy.
          if (nv.volumes[0].nFrame4D > 1) {
            nv.setFrame4D(nv.volumes[0].id, 0);
          }
        }
        setLoaded(true);
        updateTileSliceInfo();
        onReady?.(nv);
        // Fill the crosshair readout now, not at the first click.
        if (nv.volumes[0]) { try { nv.createOnLocationChange(); } catch (_e) {} }
        // baseVolume.id is only "mni152" for the actual bundled template
        // (lib/atlasConfig.js); a quick-opened file gets its own id/name and
        // skips this (handleBaseUpload/markBaseLoadedExternally own its
        // messaging instead, matching how every other base-load route works).
        if (baseVolume.id === "mni152") toast.success("MNI152 template loaded");
      })
      .catch((err) => {
        toast.error("Failed to load base volume", { description: err?.message });
        setLoadError(err?.message || "Unknown error");
        onError?.(err);
      });

    // Observe container size changes and resize the canvas pixel dimensions to
    // match before redrawing. drawScene() alone is not enough — it redraws at
    // whatever canvas.width/height currently are, which are stale after a
    // minimize→maximize cycle. We set them explicitly, guard against zero-size
    // frames, and defer via requestAnimationFrame so the DOM layout is fully
    // settled before we measure.
    const container = canvas?.parentElement;
    let rafId = null;
    // Cached GPU texture-size limit (queried once) — see layoutCanvasBox's cap.
    let maxTexSizeCache = null;

    // In-plane aspect (width/height) of the current single-slice orientation,
    // from the base volume's RAS dims × pixel spacing.
    const sliceAspect = (orientation) => {
      const v = nvRef.current?.volumes?.[0];
      const d = v?.dimsRAS || v?.hdr?.dims;
      const p = v?.pixDimsRAS || v?.hdr?.pixDims;
      if (!d || !p) return 1;
      const X = Math.abs(d[1] * (p[1] || 1));
      const Y = Math.abs(d[2] * (p[2] || 1));
      const Z = Math.abs(d[3] * (p[3] || 1));
      if (orientation === "axial") return X / Y;
      if (orientation === "coronal") return X / Z;
      if (orientation === "sagittal") return Y / Z;
      return 1;
    };

    // Largest aspect-correct box (of the current single-slice orientation) that
    // fits the container — i.e. the whole slice at zoom 1. ZOOM-INDEPENDENT: it
    // depends only on container size + orientation, so it's the stable basis for
    // the backing-store resolution (see resizeCanvas). Returns null if unsized.
    const singleFitBox = () => {
      const vw = container?.clientWidth || 0;
      const vh = container?.clientHeight || 0;
      if (vw <= 0 || vh <= 0) return null;
      const aspect = sliceAspect(sliceTypeRef.current) || 1;
      let fitW = vw, fitH = vw / aspect;
      if (fitH > vh) { fitH = vh; fitW = vh * aspect; }
      return { fitW, fitH };
    };

    // Position/size the canvas ELEMENT (CSS box only — never the backing store).
    // Single-slice modes get an aspect-correct box scaled by singleFillZoom
    // (grows past the viewport, which is overflow-clipped, so zoom fills the
    // window); other modes fill the viewport. Because this only touches CSS, a
    // zoom step is a cheap element resize the browser composites — no WebGL
    // buffer reallocation (that realloc blanks the buffer → the jitter we fixed).
    const layoutCanvasBox = () => {
      // A single-slice sliceType with an active MULTI-tile customLayout means
      // asymmetric mode is overlaying a single-slice view (setAsymmetricLayout
      // switches nv to MULTIPLANAR + a 4-tile customLayout but does NOT change
      // sliceTypeRef) — treat that as non-single so the canvas isn't boxed for
      // one slice while 4 tiles are drawn into it (bug: tiles render outside
      // their rects). Normal single-tile modes (sliceType==="multiplanar" has
      // its own 4-tile grid too, but sliceTypeRef.current is never one of the
      // three single-slice strings there, so this only rescues asymmetric).
      const nv = nvRef.current;
      const single = ["axial", "coronal", "sagittal"].includes(sliceTypeRef.current)
        && !(nv?.customLayout?.length > 1);
      if (!single) {
        canvas.style.position = "";
        canvas.style.left = canvas.style.top = canvas.style.transform = "";
        // Drop the single-mode !important width/height so the stylesheet rule
        // `canvas.niivue-canvas { width/height: 100% !important }` governs again.
        canvas.style.removeProperty("width");
        canvas.style.removeProperty("height");
        return;
      }
      const fit = singleFitBox();
      if (!fit) return;
      const z = Math.max(1, singleFillZoomRef.current || 1);
      const boxW = fit.fitW * z, boxH = fit.fitH * z;
      canvas.style.position = "absolute";
      canvas.style.left = "50%";
      canvas.style.top = "50%";
      canvas.style.transform = "translate(-50%, -50%)";
      // index.css has `canvas.niivue-canvas { width/height: 100% !important }`;
      // a plain inline style can't beat an !important stylesheet rule, so set our
      // single-mode box with priority too (inline !important wins at equal weight).
      canvas.style.setProperty("width", `${Math.round(boxW)}px`, "important");
      canvas.style.setProperty("height", `${Math.round(boxH)}px`, "important");
    };

    const resizeCanvas = () => {
      try {
        const nv = nvRef.current;
        if (!nv || !canvas) return;
        layoutCanvasBox();
        // Measure the canvas's OWN displayed (CSS) box — this is exactly what
        // NiiVue maps pointer coordinates against. Previously we sized from the
        // *container's* clientWidth, which desynced uiData.dpr from the true
        // backing-store/CSS ratio whenever the canvas's rendered box differed
        // from the container (padding/border/scrollbar/flex). That made NiiVue
        // under-scale the cursor X, leaving the right portion of every view an
        // unreachable wheel-scroll dead zone ("one hemisphere", all 3 views).
        const rect = canvas.getBoundingClientRect();
        let cssW = rect.width;
        let cssH = rect.height;
        if ((cssW <= 0 || cssH <= 0) && container) {  // fallback before first layout
          cssW = container.clientWidth;
          cssH = container.clientHeight;
        }
        if (cssW <= 0 || cssH <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        // Same asymmetric-aware predicate as layoutCanvasBox — see its comment.
        const single = ["axial", "coronal", "sagittal"].includes(sliceTypeRef.current)
          && !(nv?.customLayout?.length > 1);
        // Backing-store (WebGL drawing buffer) resolution.
        //  • Single-slice: size from the ZOOM-INDEPENDENT 1× fit box × dpr × a
        //    supersample factor — NOT the zoom-grown CSS box. So a zoom step
        //    (which only grows the CSS box) leaves canvas.width/height unchanged,
        //    i.e. no buffer realloc, no blank-flash, no jitter. NiiVue keeps
        //    rendering the whole slice into this fixed buffer (native pan2Dxyzmm
        //    stays identity in single mode); the CSS growth + overflow-clip IS
        //    the zoom, GPU-composited by the browser. Supersample keeps it crisp
        //    up to ~SS× zoom; beyond that the fit-res render is upscaled (soft).
        //  • Other modes: match the CSS box (canvas fills the viewport).
        let pw, ph;
        if (single) {
          const fit = singleFitBox();
          if (!fit) return;
          const SS = 2;
          pw = Math.round(fit.fitW * dpr * SS);
          ph = Math.round(fit.fitH * dpr * SS);
        } else {
          pw = Math.round(cssW * dpr * renderScaleRef.current);
          ph = Math.round(cssH * dpr * renderScaleRef.current);
        }
        // Never exceed the GPU's max texture size (context loss / corruption).
        if (maxTexSizeCache == null) {
          try {
            const gl = nvRef.current?.gl;
            maxTexSizeCache = (gl && gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
          } catch (_e) { maxTexSizeCache = 4096; }
        }
        const cap = Math.max(512, Math.floor(maxTexSizeCache * 0.9));
        if (pw > cap || ph > cap) {
          const s = Math.min(cap / pw, cap / ph);
          pw = Math.round(pw * s);
          ph = Math.round(ph * s);
        }
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        // Derive dpr from the ACTUAL backing-store/CSS ratio so NiiVue's
        // CSS→device pointer mapping (uiData.dpr) always matches the rendered
        // canvas — this is what eliminates the one-sided scroll dead zone, and
        // it stays correct as the CSS box grows on zoom (dpr shrinks to match).
        nv.uiData.dpr = canvas.width / cssW;
        nv.textSizePoints();
        nv.drawScene();
        recomputeMeasure2D();
        if (typeof window !== "undefined" && window.__nvScrollDebug) {
          console.debug("[resizeCanvas]", {
            canvasW: canvas.width, cssW: +cssW.toFixed(2),
            windowDpr: dpr, uiDataDpr: +nv.uiData.dpr.toFixed(4),
            realRatio: +(canvas.width / cssW).toFixed(4),
          });
        }
      } catch (_e) {}
    };

    const scheduleResize = () => {
      cancelAnimationFrame(rafId);
      // Double-rAF: the first frame lets the browser commit the new layout
      // (e.g. after a minimize→maximize), the second reads correct dimensions.
      rafId = requestAnimationFrame(() => {
        rafId = requestAnimationFrame(resizeCanvas);
      });
    };
    // Expose so zoom / orientation handlers can re-layout the single-slice box.
    resizeCanvasRef.current = resizeCanvas;
    resizeCanvas();

    // Faster 3D while moving. While a drag on the 3D tile (left = turn, right =
    // clip plane) or the wheel over it is going, a controller watches how long
    // each draw takes and, only if they run slow, steps down ray-march
    // sampling, the number of tract streamlines drawn and (in a 3D-only layout)
    // the canvas size. It never steps back up mid-interaction. When the
    // interaction ends everything snaps back and one sharp frame is drawn.
    // Slice tiles are never softened: the canvas only shrinks when the 3D view
    // fills it. NiiVue's depth pick runs on click, not during a drag, so it
    // always sees full quality. uiData.dpr is re-derived by resizeCanvas, so
    // pointer mapping stays exact throughout.
    const qualityOn = () => getPref("lowResWhileRotating") || getPref("performanceMode");
    let ctl = null;
    let ctlMin = -1;
    let active = false;
    let dragging = false;
    let wheelTimer = 0;
    let replacedDraw = null;
    let coalesced = null;
    let qRaf = 0;
    let qDirty = false;
    let badgeKey = "";
    let rotateFrom = null; // {x, y}
    const get3DTile = () => nvRef.current?.screenSlices?.find((s) => s.axCorSag === 4);
    const on3DTile = (e) => {
      const nv = nvRef.current;
      const tile = get3DTile();
      if (!tile) return false;
      const d = nv.uiData?.dpr || 1;
      const r = canvas.getBoundingClientRect();
      const x = (e.clientX - r.left) * d, y = (e.clientY - r.top) * d;
      const [l, t, w, h] = tile.leftTopWidthHeight;
      return x >= l && x <= l + w && y >= t && y <= t + h;
    };
    const setStepScale = (v) => {
      const nv = nvRef.current;
      const sh = nv?.renderShader;
      const loc = sh?.uniforms?.stepScale;
      if (!nv?.gl || !sh?.program || loc == null) return;
      nv.gl.useProgram(sh.program);
      nv.gl.uniform1f(loc, v);
    };
    const updateBadge = () => {
      const tile = get3DTile();
      const d = nvRef.current?.uiData?.dpr || 1;
      const next = active && ctl?.level > 0 && tile
        ? { left: Math.round(tile.leftTopWidthHeight[0] / d) + 8, top: Math.round(tile.leftTopWidthHeight[1] / d) + 8 }
        : null;
      const key = next ? `${next.left},${next.top}` : "";
      if (key === badgeKey) return;
      badgeKey = key;
      setPreviewBadge(next);
    };
    // Canvas size only changes when the 3D view fills the canvas.
    // Still frames: full sampling, or coarser without a GPU (softwareGL.js).
    const baseStep = () => (softwareGL() ? SOFTWARE_STEP_SCALE : 1);
    const applyLevel = (lv) => {
      const q = LEVELS[lv] || LEVELS[0];
      setStepScale(Math.max(q.stepScale, baseStep()));
      tractRenderStateRef.current.lodFraction = q.tractFraction;
      const nv = nvRef.current;
      const only3D = sliceTypeRef.current === "render" && !(nv?.customLayout?.length > 1);
      const scale = only3D ? q.canvasScale : 1;
      if (renderScaleRef.current !== scale) {
        renderScaleRef.current = scale;
        resizeCanvas();
      }
    };
    const startInteraction = () => {
      const nv = nvRef.current;
      if (active || !nv || !qualityOn()) return;
      // Switched on, it is always coarser while turning, not only when frames
      // run slow: on a fast machine it never showed and saved nothing (feel
      // test 25 Nov: "it could look worse and be even less expensive").
      const minLevel = getPref("performanceMode") ? 2 : 1;
      if (!ctl || ctlMin !== minLevel) { ctl = createQualityController({ minLevel }); ctlMin = minLevel; }
      active = true;
      let applied = ctl.start();
      applyLevel(applied);
      replacedDraw = nv.drawScene;
      const tick = () => {
        qRaf = 0;
        if (!qDirty) return;
        qDirty = false;
        const t0 = performance.now();
        try { replacedDraw.call(nv); } catch (_e) {}
        const t1 = performance.now(); // drawScene ends in gl.finish(), so this includes GPU time
        const lv = ctl.frame(t1 - t0, t1);
        if (lv !== applied) { applied = lv; applyLevel(lv); }
        updateBadge();
      };
      coalesced = () => {
        qDirty = true;
        if (!qRaf) qRaf = requestAnimationFrame(tick);
      };
      nv.drawScene = coalesced;
      updateBadge();
    };
    const endInteraction = () => {
      dragging = false;
      rotateFrom = null;
      clearTimeout(wheelTimer);
      wheelTimer = 0;
      if (!active) return;
      active = false;
      const nv = nvRef.current;
      if (qRaf) { cancelAnimationFrame(qRaf); qRaf = 0; }
      qDirty = false;
      // Put back exactly what we replaced (the volume-clip wrapper).
      if (nv && nv.drawScene === coalesced) nv.drawScene = replacedDraw;
      coalesced = null;
      replacedDraw = null;
      ctl.end();
      setStepScale(baseStep());
      tractRenderStateRef.current.lodFraction = 1;
      updateBadge();
      if (!nv) return;
      if (renderScaleRef.current !== 1) {
        renderScaleRef.current = 1;
        resizeCanvas(); // draws a sharp frame
      } else {
        nv.drawScene();
      }
    };
    ensureStillRef.current = endInteraction;
    const handleRotateDown = (e) => {
      rotateFrom = (e.button === 0 || e.button === 2) && qualityOn() && on3DTile(e)
        ? { x: e.clientX, y: e.clientY } : null;
    };
    const handleRotateMove = (e) => {
      if (!rotateFrom || dragging) return;
      if (Math.hypot(e.clientX - rotateFrom.x, e.clientY - rotateFrom.y) < 4) return;
      dragging = true;
      startInteraction();
    };
    const handleRotateUp = () => {
      rotateFrom = null;
      if (!dragging) return;
      dragging = false;
      if (!wheelTimer) endInteraction();
    };
    const handleQualityWheel = (e) => {
      if (!qualityOn() || !on3DTile(e)) return;
      startInteraction();
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(() => {
        wheelTimer = 0;
        if (!dragging) endInteraction();
      }, 200);
    };
    const handleVisibility = () => { if (document.hidden) ctl?.reset(); };
    canvas.addEventListener("pointerdown", handleRotateDown, true);
    canvas.addEventListener("wheel", handleQualityWheel, { capture: true, passive: true });
    window.addEventListener("pointermove", handleRotateMove, true);
    window.addEventListener("pointerup", handleRotateUp, true);
    window.addEventListener("pointercancel", handleRotateUp, true);
    document.addEventListener("visibilitychange", handleVisibility);

    let ro;
    if (container && typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(scheduleResize);
      ro.observe(container);
    }
    window.addEventListener("resize", scheduleResize);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", scheduleResize);
      try { endInteraction(); } catch (_e) {}
      ensureStillRef.current = null;
      try { canvas.removeEventListener("wheel", handleQualityWheel, true); } catch (_e) {}
      try { document.removeEventListener("visibilitychange", handleVisibility); } catch (_e) {}
      try { canvas.removeEventListener("pointerdown", handleRotateDown, true); } catch (_e) {}
      window.removeEventListener("pointermove", handleRotateMove, true);
      window.removeEventListener("pointerup", handleRotateUp, true);
      window.removeEventListener("pointercancel", handleRotateUp, true);
      try { canvas.removeEventListener("dblclick", handleDblClick); } catch (_e) {}
      try { canvas.removeEventListener("mousemove", handleMouseMove); } catch (_e) {}
      try { canvas.removeEventListener("mouseleave", handleMouseLeave); } catch (_e) {}
      try { canvas.removeEventListener("pointerdown", handleDrawStart); } catch (_e) {}
      try { canvas.removeEventListener("pointerup", handleDrawEnd); } catch (_e) {}
      try { canvas.removeEventListener("pointerdown", handleSphereToolDown); } catch (_e) {}
      try { canvas.removeEventListener("pointermove", handleSphereToolMove); } catch (_e) {}
      try { canvas.removeEventListener("pointerup", handleSphereToolUp); } catch (_e) {}
      try { canvas.removeEventListener("pointercancel", handleSphereToolUp); } catch (_e) {}
      try { sphereToolWrap?.removeEventListener("mousedown", blockNativeSphereToolMouse, true); } catch (_e) {}
      try { sphereToolWrap?.removeEventListener("mousemove", blockNativeSphereToolMouse, true); } catch (_e) {}
      try { sphereToolWrap?.removeEventListener("mouseup", blockNativeSphereToolMouse, true); } catch (_e) {}
      try { canvas.removeEventListener("pointerdown", snapshotDrawFreeze, true); } catch (_e) {}
      try { window.removeEventListener("pointerup", clearDrawFreeze, true); } catch (_e) {}
      try { window.removeEventListener("pointercancel", clearDrawFreeze, true); } catch (_e) {}
      try { canvas.removeEventListener("contextmenu", suppressContextMenu); } catch (_e) {}
      try { canvas.removeEventListener("pointerdown", handleRightDown); } catch (_e) {}
      try { canvas.removeEventListener("pointermove", handleRightMove); } catch (_e) {}
      try { canvas.removeEventListener("pointerup", handleRightUp); } catch (_e) {}
      try { canvas.removeEventListener("pointercancel", handleRightUp); } catch (_e) {}
      // Failure mode audited for item 117: cancelling without nulling would
      // leave redrawRafRef permanently non-null (a dead handle that will
      // never fire), silently short-circuiting every future scheduleRedraw()
      // withVolumeUpdate=true call for the rest of the session (StrictMode's
      // dev-only mount->cleanup->mount can hit this path). Reset it so a
      // fresh scheduleRedraw() after remount can schedule again.
      if (redrawRafRef.current != null) {
        cancelAnimationFrame(redrawRafRef.current);
        redrawRafRef.current = null;
      }
      // Tract-renderer GL resources (compiled programs cached per Niivue
      // instance) are created lazily inside the drawMesh3D override
      // installed above — release them here so they don't leak across
      // remounts/HMR. Also restores nv.drawMesh3D to niivue's original
      // implementation (idempotent — safe even if install never ran).
      uninstallTractRenderer(nv);
      uninstallVolumeClipPass(nv);
      uninstallCustomRenderShader(nv);
      uninstallSliceBackgroundShader(nv);
      // Dispose the NiiVue instance itself: removes its OWN internal
      // canvas listeners (wheel/mousedown/mouseup/mousemove/dblclick/
      // keyboard/touch/drag, registered via registerInteractions with an
      // AbortController) plus its own resize observer/listener. Without
      // this, React.StrictMode's dev-only double-invoke (mount->cleanup->
      // mount) leaves this first instance's listeners alive on the shared
      // canvas — an orphaned "ghost" instance that still holds the
      // original volume and redraws its stale scene on stray wheel events.
      // Safe/idempotent: internally null-guards its own observer/
      // controller refs, and touches no GL resources, so it doesn't
      // conflict with the tract-renderer/volume-clip-pass GL cleanup above
      // (uninstallTractRenderer/uninstallVolumeClipPass, formerly the
      // now-deleted ghost pass's cleanup) or this effect's own `window`
      // resize listener (already removed above; NiiVue tracks its own
      // separate resize listener internally).
      try { nv.cleanup?.(); } catch (_e) { /* best-effort teardown */ }
      nvRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const nv = nvRef.current;
    if (!nv || !loaded) return;
    const map = {
      multiplanar: SLICE_TYPE.MULTIPLANAR,
      axial: SLICE_TYPE.AXIAL,
      coronal: SLICE_TYPE.CORONAL,
      sagittal: SLICE_TYPE.SAGITTAL,
      render: SLICE_TYPE.RENDER,
      // The mosaic string (setMosaic, pushed by Dashboard right after this)
      // overrides the slice type while it's set; AXIAL is just a 2D fallback.
      mosaic: SLICE_TYPE.AXIAL,
    };
    // "multiplanar" always uses our own grid layout (see MULTIPLANAR_GRID_LAYOUT);
    // single-view modes use niivue's native rendering (no customLayout needed).
    // Asymmetric mode's own layout (set via setAsymmetricLayout) takes over
    // right after this when both toggle together — see that method.
    nv.customLayout = sliceType === "multiplanar" ? MULTIPLANAR_GRID_LAYOUT : [];
    nv.setSliceType(map[sliceType] ?? SLICE_TYPE.MULTIPLANAR);
    // Reset BOTH zoom systems on every view-mode change — resets the native
    // pan2Dxyzmm zoom too, so a stale multiplanar zoom can't stick in (and block
    // zoom-out of) a single slice. See resetAllZoom.
    resetAllZoom();
    // layoutCanvasBox() sizes the canvas box imperatively (bypassing React's
    // style diffing), so switching orientation — including between two
    // single-slice modes, whose style objects are identical — would otherwise
    // leave the canvas boxed for the PREVIOUS orientation until an unrelated
    // window resize happens to fire the ResizeObserver. Force a relayout here.
    resizeCanvasRef.current?.();
    recomputeMeasure2D();
    updateActiveTileHighlight();
    updateTileSliceInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sliceType, loaded]);

  useEffect(() => {
    updateActiveTileHighlight();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrientation]);

  // crop-to-slab's 2D analogue. niivue frustum-clips the 2D mesh draw to a
  // slab of opts.meshThicknessOn2D mm (calculateMvpMatrix2D). The 3D
  // shader-side slab discard is disabled permanently, so this 2D mapping is
  // the ONLY place slabMM has any visible effect. There is no on/off toggle —
  // the slab is always active, so the mapping is unconditional (no more
  // `slabEnabled ? slabMM : 5` fallback). Also pushes the latest tractRender
  // prop into the live ref tractRenderStateRef (uniform-only, never
  // rebuilds) — Dashboard's own setTractRenderOptions push (via the
  // imperative handle) covers every field including this one; this effect
  // additionally owns the niivue-native opts.meshThicknessOn2D field, which
  // setTractRenderOptions does not touch.
  useEffect(() => {
    const nv = nvRef.current; if (!nv) return;
    nv.opts.meshThicknessOn2D = tractRender.slabMM;
    Object.assign(tractRenderStateRef.current, tractRender);
    // Measured bug, not a style choice. scheduleRedraw(false) defers to
    // requestAnimationFrame, and on this path that frame was never arriving —
    // the 2D tiles only picked up a changed meshThicknessOn2D when some other
    // canvas interaction happened to call drawScene() synchronously
    // afterward. Verified separately that drawScene() alone DOES honour a
    // changed meshThicknessOn2D (coronal tile: 2,054 tract px @2mm vs 5,537
    // @50mm), so the option plumbing was fine and only the redraw was
    // missing. Call drawScene() directly and synchronously here instead of
    // routing through scheduleRedraw — deliberately NOT changing
    // scheduleRedraw itself, which is used throughout this component and
    // elsewhere; widening this fix into it risks unrelated redraw regressions.
    nv.drawScene();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tractRender.slabMM]);

  // Recomputes the 2D-slice overlay positions for the current measurement
  // points. A point's marker+label only appears on a 2D tile whose displayed
  // slice matches that point's coordinate on the relevant axis —
  // frac2canvasPosWithTile returns null otherwise, which is exactly the
  // "only visible on the matching slice" behaviour asked for. Called after
  // every crosshair move, resize, layout change, and slice-type change.
  const recomputeMeasure2D = () => {
    const nv = nvRef.current;
    if (!nv) return;
    const pts = measurementPointsRef.current;
    if (!pts.length) { setMeasure2D((p) => (p.length ? [] : p)); return; }
    const dpr = nv.uiData?.dpr || 1;
    const out = [];
    for (const p of pts) {
      try {
        const frac = nv.mm2frac(p.mm);
        const hit = nv.frac2canvasPosWithTile?.(frac);
        if (hit?.pos) {
          out.push({
            id: p.id, label: p.label,
            colorIdx: (p.colorIdx ?? 0) % MEASURE_NBANDS,
            x: hit.pos[0] / dpr, y: hit.pos[1] / dpr,
          });
        }
      } catch (_e) { /* projection is best-effort */ }
    }
    setMeasure2D(out);
  };

  // Compute a volume's current world-space center (mm) via its own voxel-space
  // center and matRAS. dimsRAS/hdr.dims are NIfTI-style [ndims, nx, ny, nz, ...]
  // (see lib/volumeAnalysis.js's established indexing convention).
  const volumeCenterMM = (v) => {
    const d = v?.dimsRAS || v?.hdr?.dims;
    if (!d || !v?.matRAS) return null;
    const voxelCenter = [d[1] / 2, d[2] / 2, d[3] / 2];
    try {
      return v.vox2mm(voxelCenter, v.matRAS);
    } catch (_e) {
      return null;
    }
  };

  // If a volume's header has neither sform nor qform set (sform_code===0 &&
  // qform_code===0), nifti-reader-js falls back to a spec-documented "Method 0"
  // affine: diagonal voxel-size scaling with ZERO translation — so voxel (0,0,0)
  // lands at world (0,0,0)mm, meaning the volume's CORNER (not its center) sits
  // on the origin, and the volume renders shifted off into a corner / outside
  // the brain. Well-formed files (a real sform or qform — the vast majority)
  // are completely untouched by this check.
  // `targetVol`, if given, re-centers `vol` on THAT volume's current world
  // center (used for overlays, so they land on the base volume regardless of
  // where the base itself ended up); omitted/null re-centers on world origin
  // [0,0,0] (used for the base volume itself). Returns true if the correction
  // fired (caller is responsible for nv.updateGLVolume() + a toast).
  const correctDegenerateAffineIfNeeded = (vol, targetVol = null) => {
    try {
      if (!vol?.hdr) return false;
      if (vol.hdr.sform_code !== 0 || vol.hdr.qform_code !== 0) return false;
      const currentCenterMM = volumeCenterMM(vol);
      if (!currentCenterMM) return false;
      let targetCenterMM = [0, 0, 0];
      if (targetVol && targetVol !== vol) {
        const tc = volumeCenterMM(targetVol);
        if (tc) targetCenterMM = tc;
      }
      const translation = [
        targetCenterMM[0] - currentCenterMM[0],
        targetCenterMM[1] - currentCenterMM[1],
        targetCenterMM[2] - currentCenterMM[2],
      ];
      vol.applyTransform({ translation, rotation: [0, 0, 0], scale: [1, 1, 1] });
      return true;
    } catch (_e) {
      return false;
    }
  };

  // Helper: get volume by id from our internal map (more reliable than name match)
  const findVolume = (id) => {
    const nv = nvRef.current;
    if (!nv) return { vol: null, idx: -1 };
    const vol = volumeMap.current.get(id);
    if (!vol) return { vol: null, idx: -1 };
    const idx = nv.volumes.indexOf(vol);
    return { vol, idx };
  };

  useImperativeHandle(ref, () => ({
    getNiivue: () => nvRef.current,

    // Ends any "faster 3D while moving" interaction now, so a capture sees a
    // full-quality frame.
    ensureStillQuality: () => ensureStillRef.current?.(),

    // mrview-parity tractography global render controls.
    // Patches tractRenderStateRef.current in place — read live, every frame,
    // inside the drawMesh3D wrapper (lib/gl/tractRenderer.js) — so this NEVER
    // rebuilds a buffer, only changes what gets read as a uniform next
    // frame. setTractClip/setTractVisible live in lib/viewer/meshApi.js
    // (createMeshApi below) since they need meshMap, not tractRenderStateRef.
    setTractRenderOptions: (patch) => {
      const st = tractRenderStateRef.current;
      Object.assign(st, patch);
      if (patch.thicknessUI !== undefined) st.thicknessMM = sliderToThicknessMM(patch.thicknessUI);
      scheduleRedraw(false); // uniform-only: never rebuild
    },

    // Base/overlay volume load, threshold, colormap methods (lib/viewer/volumeApi.js).
    ...createVolumeApi(ctxRef.current, {
      correctDegenerateAffineIfNeeded, resetOverlayTexture, findVolume, emitHistory,
      setMeasure2D, setMeasureHover,
    }),

    // Measurement point markers (lib/viewer/markers.js).
    ...createMarkersApi(ctxRef.current, { recomputeMeasure2D }),

    // Brief effects over the viewer: bloom, ring, glide, develop (lib/viewer/effects.js).
    ...createEffectsApi(ctxRef.current, { fxLayerRef }),

    // Asymmetric layout + canvas-px hit-testing (lib/viewer/layout.js).
    ...createLayoutApi(ctxRef.current, { updateActiveTileHighlight, updateTileSliceInfo, setSideLayout, setHoveredSlice }),

    // Mesh / tract loading + per-mesh display controls (lib/viewer/meshApi.js).
    ...createMeshApi(ctxRef.current, { scheduleRedraw }),

    // View & navigation: crosshair, clip plane, zoom/pan, slice stepping (lib/viewer/navigation.js).
    ...createNavigationApi(ctxRef.current, { scheduleRedraw, applyZoomFactor, resetAllZoom, updateTileSliceInfo }),

    // 4D frame stepping for the base volume (lib/viewer/frameApi.js).
    ...createFrameApi(ctxRef.current, { scheduleRedraw }),

    // Save a PNG of the scene (lib/viewer/screenshot.js).
    ...createScreenshotApi(ctxRef.current, () => ensureStillRef.current?.()),

    // Semi-automatic click-to-segment (lib/viewer/segmentation.js).
    ...createSegmentationApi(ctxRef.current),

    // Drawing API: enable/disable, tool mode, undo/redo, morph, sphere-paint,
    // interpolation, load/save (lib/viewer/drawingApi.js).
    ...createDrawingApi(ctxRef.current, {
      setDrawingActive, snapshotForUndo, emitHistory,
      interpolatablePair, distinctSliceEntriesForOrientation,
      resolveInterpolateAllOrientation, emitInterpolateState, rasterizeSphere,
    }),
    // Brush mode (2D/3D) setter — updates brushModeRef, which the pointer
    // handlers read live on every event.
    setBrushMode: (mode) => {
      brushModeRef.current = mode === "3D" ? "3D" : "2D";
    },

    // Force an immediate canvas resize, bypassing the ResizeObserver's
    // double-rAF debounce (scheduleResize). Callers that resize this
    // component's container out-of-band — e.g. Dashboard's sidebar drag
    // handle — normally rely on that ResizeObserver, but rAF doesn't fire in
    // some backgrounded/headless contexts, so this gives them a direct,
    // synchronous path to land the final size.
    forceResizeCanvas: () => resizeCanvasRef.current?.(),
  }));

  return (
    <div className={`relative h-full w-full ${whiteBackground ? "bg-white" : "bg-black"} overflow-hidden`} data-testid="niivue-viewer">
      {/* Marks for lib/viewer/effects.js, over the canvas, never in the way of a click. */}
      <div ref={fxLayerRef} className="fx-layer" aria-hidden="true" />
      {/* In single-slice modes resizeCanvas() sizes/positions the canvas
          imperatively (aspect-correct box × fill-zoom), so the style prop must
          NOT set width/height there or React would clobber it each render. */}
      <canvas
        ref={canvasRef}
        className="niivue-canvas"
        id="niivue-canvas"
        data-testid="niivue-canvas"
        style={
          ["axial", "coronal", "sagittal"].includes(sliceType)
            ? { display: "block" }
            : { width: "100%", height: "100%", display: "block" }
        }
      />
      {previewBadge && (
        <div className="absolute pointer-events-none z-20 px-2 py-1 bg-black/60 text-white/80 cap"
          style={{ left: previewBadge.left, top: previewBadge.top }} data-testid="preview-badge">
          Preview
        </div>
      )}
      {/* Draw-mode indicator: accent inset border + badge. pointer-events:none so
          it never blocks painting on the canvas underneath. */}
      {drawingActive && (
        <div className="absolute inset-0 pointer-events-none z-20" data-testid="draw-mode-indicator">
          <div className="absolute inset-0 border-2 border-primary/80" />
          <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-1 bg-primary text-primary-foreground cap shadow">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-primary-foreground animate-pulse" />
            {drawToolLabel ? `Draw mode \u2013 ${drawToolLabel}` : "Draw mode"}
          </div>
        </div>
      )}
      {sideLayout.length > 0 && (
        <div className="absolute inset-0 pointer-events-none">
          {sideLayout.map(({ key, label, position }) => {
            const [x, y, w, h] = position;
            const isHovered = hoveredSlice === key;
            return (
              <div
                key={key}
                className={`absolute transition-all duration-150 ${
                  isHovered ? "border border-white/60" : "border border-transparent"
                }`}
                style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
              >
                <span className="absolute top-1.5 left-1.5 text-[11.5px] font-medium text-white/50 bg-black/40 px-1.5 py-0.5 rounded-sm select-none">
                  {label}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {/* Marks which 2D tile arrow-key slice-stepping currently targets
          (the last clicked/scrolled orientation) whenever more than one
          tile is visible. */}
      {activeTileRect && (
        <div className="absolute inset-0 pointer-events-none">
          <div
            className="absolute border-2 border-primary/60"
            style={{
              opacity: tileHighlightVisible ? 1 : 0,
              transition: "left 150ms, top 150ms, width 150ms, height 150ms, opacity 400ms",
              left: `${activeTileRect[0] * 100}%`,
              top: `${activeTileRect[1] * 100}%`,
              width: `${activeTileRect[2] * 100}%`,
              height: `${activeTileRect[3] * 100}%`,
            }}
          />
        </div>
      )}
      {/* Per-tile slice-index readout, e.g. "Ax 84/182", bottom-right corner
          of each visible 2D tile. */}
      {tileSliceInfo.length > 0 && (
        <div className="absolute inset-0 pointer-events-none">
          {tileSliceInfo.map(({ key, position, text }) => {
            const [x, y, w, h] = position;
            return (
              <div
                key={key}
                className="absolute"
                style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
              >
                <span className="absolute bottom-1 right-1.5 text-[10.5px] font-mono tabular-nums text-white/50 bg-black/40 px-1 py-0.5 rounded-sm select-none">
                  {text}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {/* Mosaic strip's single L/R marker, just inside the first tile's left
          edge (see mosaicSide). */}
      {mosaicSide && (
        <div
          className="absolute pointer-events-none flex items-center"
          style={{
            left: `${mosaicSide.position[0] * 100}%`,
            top: `${mosaicSide.position[1] * 100}%`,
            height: `${mosaicSide.position[3] * 100}%`,
          }}
          data-testid="mosaic-side-marker"
        >
          <span className="ml-1.5 text-[15px] font-semibold text-white/85 select-none [text-shadow:0_0_3px_rgba(0,0,0,0.9)]">
            {mosaicSide.text}
          </span>
        </div>
      )}
      {/* Measurement point markers (ruler A/B, midline landmark). Colors are
          fixed (not theme tokens) for the same reason as the side-layout
          labels above: this overlays the permanently-dark canvas, not an
          adaptive panel. */}
      {measure2D.length > 0 && (
        <div className="absolute inset-0 pointer-events-none">
          {measure2D.map((m) => {
            const rgb = MEASURE_COLORS_RGB[m.colorIdx].join(",");
            return (
              <div
                key={`measure2d-${m.id}`}
                className="absolute flex flex-col items-center"
                style={{ left: `${m.x}px`, top: `${m.y}px`, transform: "translate(-50%, -50%)" }}
              >
                <span
                  className="text-[13px] font-bold leading-none select-none"
                  style={{ color: `rgb(${rgb})`, textShadow: "0 0 3px rgba(0,0,0,0.9), 0 0 1px rgba(0,0,0,0.9)" }}
                >
                  ×
                </span>
                <span
                  className="mt-0.5 cap px-1 rounded-sm select-none whitespace-nowrap"
                  style={{ color: `rgb(${rgb})`, background: "rgba(0,0,0,0.55)" }}
                >
                  {m.label}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {measureHover && (
        <div
          className="absolute pointer-events-none"
          style={{ left: `${measureHover.x}px`, top: `${measureHover.y - 16}px`, transform: "translate(-50%, -100%)" }}
        >
          <span
            className="block cap px-1.5 py-0.5 rounded-sm select-none whitespace-nowrap"
            style={{
              color: `rgb(${MEASURE_COLORS_RGB[measureHover.colorIdx].join(",")})`,
              background: "rgba(0,0,0,0.75)",
              border: `1px solid rgb(${MEASURE_COLORS_RGB[measureHover.colorIdx].join(",")})`,
            }}
          >
            {measureHover.label}
          </span>
        </div>
      )}
      {brushHover && (
        <div
          className="absolute rounded-full pointer-events-none"
          style={{
            left: `${brushHover.x}px`,
            top: `${brushHover.y}px`,
            width: `${brushHover.diameterPx}px`,
            height: `${brushHover.diameterPx}px`,
            transform: "translate(-50%, -50%)",
            border: "1px solid rgba(255,255,255,0.85)",
            boxShadow: "0 0 0 1px rgba(0,0,0,0.65)",
          }}
        />
      )}
      {!loaded && loadError && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none" data-testid="base-load-error">
          <div className="flex max-w-[320px] flex-col items-center gap-1.5 px-4 text-center">
            <div className="text-[13px] text-[#F3EFE8]">Couldn't load {baseVolume.name || "the base volume"}</div>
            <div className="font-mono text-[11px] text-[#8C857B]">{loadError}</div>
            <div className="text-[12px] text-[#8C857B]">
              Check that the backend is running, then reload — or open another scan from Base volume.
            </div>
          </div>
        </div>
      )}
      {!loaded && !loadError && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="flex flex-col items-center gap-3">
            <div className="h-1 w-32 overflow-hidden rounded-full bg-[#2A2825]">
              <div className="h-full w-1/3 bg-[#F3EFE8] animate-pulse" />
            </div>
            {/* Fixed mid gray: readable on the canvas backdrop whether it
                is black (default) or white (the optional white background). */}
            <div className="cap text-[#8C857B]">
              loading mni152 template…
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

export default NiivueViewer;
