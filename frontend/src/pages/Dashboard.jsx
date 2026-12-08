import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  LayoutGrid, Box, Camera, Crosshair as CrosshairIcon, Activity, Scissors, PencilRuler, Plus,
  Trash2, Columns3, Ruler, Save, FolderOpen, GitCompareArrows, GitBranch, X, Network,
  PanelLeftClose, PanelLeftOpen, PanelTopClose, PanelTopOpen, Minimize2, Contrast, Move,
  Keyboard, ZoomIn, PanelsTopLeft, Lock, LockOpen, ChevronsDownUp, ChevronsUpDown, ChevronDown, Package, Pin, Pencil,
  GalleryHorizontal, Minus, AlertTriangle, MoreHorizontal, SlidersHorizontal, Sun, Moon,
  Search, Maximize2, Settings, ChevronsLeft, ChevronsRight,
} from "lucide-react";
import NiivueViewer from "@/components/NiivueViewer";
import { TransformPivotContext } from "@/components/OverlayTransformControls";
import { ColorLockContext } from "@/components/LayerControlAdvanced";
import { getMniLibrary, setMniLibrary } from "@/lib/mniLibrary";
import { SaveWorkspaceDialog } from "@/components/SaveWorkspaceDialog";
import { NVImage } from "@niivue/niivue";
import GotoMniInput from "@/components/GotoMniInput";
import SplashScreen from "@/components/SplashScreen";
// The COPHE cup at icon size (96 px, ~3 KB): small enough that the build
// inlines it, so it is on screen with the first paint and can't fail to load.
// The full drawing (cophe-logo.jpg, 1558 px) stays for the loading screens.
import copheLogo from "@/assets/cophe-mark-96.jpg";
import ColorBarStack from "@/components/ColorBarStack";
import FrameStepper from "@/components/FrameStepper";
import { DockedGroup, SidebarSection, SidebarGroup, SidebarSectionsContext, useSidebarSectionsController } from "@/components/SidebarSection";
import { CrosshairInfo } from "@/components/CrosshairInfo";
import { DrawingPanel } from "@/components/DrawingPanel";
import { LesionQcDialog, SHOW_PLANE_EVENT } from "@/components/LesionQcDialog";
import { FixPreviewBar, previewFindingFix } from "@/components/FixPreviewBar";
import { cancelFixPreview, cancelFixPreviewIfDrawingChanged } from "@/lib/fixPreview";
import { useLqtpyFeature } from "@/hooks/useLqtpyFeature";
import { viewerDrawingStats } from "@/lib/drawingStats";
import { DrawSliceCounts } from "@/components/DrawSliceCounts";
import { ScreenshotOptionsDialog } from "@/components/ScreenshotOptionsDialog";
import { CROSSHAIR_RGBA } from "@/lib/crosshairColors";
import { crowdingRef } from "@/lib/toolbarCrowding";
import { PreferencesDialog } from "@/components/PreferencesDialog";
import { FirstRun } from "@/components/FirstRun";
import { HomeScreen } from "@/components/HomeScreen";
import { CommandPalette } from "@/components/CommandPalette";
import { AppTitleBar } from "@/components/AppTitleBar";
import { Movable, DockProvider, DockLane, DockTree, toggleSide } from "@/components/Movable";
import { placedKinds, treeOf } from "@/lib/dockTree";
import { DockLayoutsMenu, applyLayout, saveLayout } from "@/components/DockLayoutsMenu";
import { DockTestPanels, randomLayout, setTestPanels } from "@/components/DockTestPanels";
import { insideGrid, publishCrosshairValues, valuesByLayer } from "@/lib/crosshairValues";
import { BesideReadout } from "@/components/BesideReadout";
import { SECTIONS, SECTION_IDS } from "@/lib/sections";
import { allPresets, applyPreset } from "@/lib/presets";
import { InspectorContext, inspectorSummary } from "@/lib/inspector";
import { getPref, usePrefSelector, usePreference, writePref, HEADER_BUTTON_IDS } from "@/lib/preferences";
import { markFresh } from "@/lib/viewer/effects";
import { useShortcutHints } from "@/hooks/useShortcutHints";
import { useFlipReorder } from "@/hooks/useFlipReorder";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useWindowLook } from "@/hooks/useWindowLook";
import { showScreenshotToast } from "@/components/ScreenshotToast";
import { checkForUpdate } from "@/lib/updateCheck";
import { NiftiHeaderDialog, NiftiHeaderContext } from "@/components/NiftiHeaderDialog";
import { useLesionQcIdle } from "@/hooks/useLesionQcIdle";
import { useClickOutside } from "@/hooks/use-click-outside";
import { isTypingTarget, useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useTheme } from "@/hooks/use-theme";
import { lazyWithRetry } from "@/lib/lazyWithRetry";

// Code-split the heavy, mount-gated panels: each is only rendered inside a
// collapsed SidebarSection (or a dialog), so lazyWithRetry defers its chunk
// until the user actually opens it, and retries once on network failure.
// SidebarSection provides the Suspense + ChunkErrorBoundary.
const MeasurePanel         = lazyWithRetry(() => import("@/components/MeasurePanel"));
const LongitudinalPanel    = lazyWithRetry(() => import("@/components/LongitudinalPanel"));
const TractDissectionPanel = lazyWithRetry(() => import("@/components/TractDissectionPanel"));
const DaLnMapperPanel      = lazyWithRetry(() => import("@/components/DaLnMapperPanel"));
import { Slider } from "@/components/ui/slider";
import { EditableNumber } from "@/components/ui/editable-number";
import { ContextMenu, useContextMenu } from "@/components/ui/context-menu";
import { WindowDragHud } from "@/components/WindowDragHud";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  BASE_VOLUME, NO_BASE, RETINOTOPY_LAYERS, WHITE_MATTER_RETINOTOPY_LAYERS,
  WANG_LABELS, VAREA_LABELS,
} from "@/lib/atlasConfig";
// Atlases come from the registry (/api/atlases), not a hardcoded array. The
// old STANDARD_ATLASES constant could not react to an install, an uninstall or
// a reorder, and had drifted to list 6 of the 11 atlases actually on disk.
import { useAtlases, useAtlasRegions, useResolveAtlas } from "@/hooks/use-atlases";
import { patchAtlas, regionMask } from "@/lib/atlasApi";
import { toNameMap } from "@/lib/atlasLabels";
import { createRightClickGate } from "@/lib/rightClickGate";
import { niftiFileFor } from "@/lib/mif";
// Cortical (Benson) + white-matter (template) layers share the same
// toggle/load/colorbar plumbing. The WM .nii.gz files are produced offline and
// may be absent — toggling one surfaces a "failed to load" toast (graceful), and
// the legend stays empty until installed.
const ALL_RETINOTOPY_LAYERS = [
  ...RETINOTOPY_LAYERS,
  ...WHITE_MATTER_RETINOTOPY_LAYERS,
];

// Fold an angle into [-180, 180) — used by the clip-plane az/el right-drag so
// a sustained drag wraps continuously instead of pinning at a slider end.
const wrapTurn = (deg) => (((deg + 180) % 360) + 360) % 360 - 180;
import { VISFATLAS_NAV_MM } from "@/lib/visfAtlasColormap";
import { lockedColorRange, robustRange } from "@/lib/volumeAnalysis";
import { captureLayerStyle, rangesToReapply } from "@/lib/editCarryOver";
import { measurementsToMarkers } from "@/lib/measure";
import {
  computeVoxelCounts, unionCounts, affectedSet, mergeRanges,
  classifyHemifield, buildSummary,
  computeVoxelCounts2D, unionGrids,
} from "@/lib/retinotopyAnalysis";
import { normalizeTransform, isIdentityTransform, IDENTITY_TRANSFORM } from "@/lib/overlayTransform";
import { fileWithAffine } from "@/lib/overlayBake";
import { baseIsMniTemplateGrid } from "@/lib/mniGrid";
import { applyQcFix } from "@/lib/lesionQc";
import { undoToastOptions } from "@/lib/undoToast";
import { pushUndo, takeUndo } from "@/lib/appUndo";
import {
  fileToBase64, base64ToFile, saveWorkspace, openWorkspace, saveBinaryFile,
} from "@/lib/workspace";
import {
  MOSAIC_COUNT_MIN, MOSAIC_COUNT_MAX, MOSAIC_ROWS_MIN, MOSAIC_ROWS_MAX, MOSAIC_GAP_MIN, MOSAIC_GAP_MAX,
} from "@/lib/viewer/mosaic";
import { toast } from "sonner";
import { useBaseVolume } from "@/hooks/useBaseVolume";
import { useTracts } from "@/hooks/useTracts";
import { useQuickOpenFile } from "@/hooks/useQuickOpenFile";
import { DEFAULT_TRACT_RENDER } from "@/lib/gl/tractSettings";
import { TractographySection } from "@/pages/sections/TractographySection";
import { RetinotopySection } from "@/pages/sections/RetinotopySection";
import { BaseVolumeSection } from "@/pages/sections/BaseVolumeSection";
import { LesionMasksSection } from "@/pages/sections/LesionMasksSection";
import { ReportSection } from "@/pages/sections/ReportSection";
import { AtlasesSection } from "@/pages/sections/AtlasesSection";
import { ActivationMapsSection } from "@/pages/sections/ActivationMapsSection";
import { ModuleGate } from "@/components/ModuleGate";
import { ModuleStore } from "@/components/ModuleStore";
const AtlasManager = lazyWithRetry(() => import("@/components/AtlasManager"));
import { useModules } from "@/hooks/use-modules";
import { ensureOk } from "@/lib/http";

// `label` is the full name (tooltip); `short` is the toolbar text, `tiny` what
// it shortens to in a narrow viewer (none = icon only).
const SLICE_MODES = [
  { id: "multiplanar", label: "Multiplanar + 3D", short: "MPR + 3D", icon: LayoutGrid, showIcon: true },
  { id: "render", label: "3D render", short: "3D", icon: Box, showIcon: true },
  { id: "axial", label: "Axial", short: "Axial", tiny: "Ax", icon: Activity },
  { id: "coronal", label: "Coronal", short: "Coronal", tiny: "Cor", icon: Activity },
  { id: "sagittal", label: "Sagittal", short: "Sagittal", tiny: "Sag", icon: Activity },
  { id: "mosaic", label: "Mosaic", short: "Mosaic", icon: GalleryHorizontal, showIcon: true },
];

// The sagittal flip button's glyph: the ⇆ pair, with the arrow for the way
// the nose faces lit in Crema and the other dimmed. (lucide's ArrowLeftRight
// paths: the top arrow points left, the bottom one right.)
const NoseFlipIcon = ({ left }) => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g className={left ? "text-crema" : "opacity-35"} stroke="currentColor" strokeWidth={left ? 2.4 : 2}>
      <path d="M8 3 4 7l4 4" /><path d="M4 7h16" />
    </g>
    <g className={left ? "opacity-35" : "text-crema"} stroke="currentColor" strokeWidth={left ? 2 : 2.4}>
      <path d="m16 21 4-4-4-4" /><path d="M20 17H4" />
    </g>
  </svg>
);

// Mosaic bottom-bar "label − N +" control (slices per row, rows). `onChange`
// is a state setter and gets a functional update, so fast repeated clicks
// that land before the next render aren't lost.
const MosaicStepper = ({ label, noun, value, onChange, min, max, testId }) => {
  const btn = "flex h-5 w-5 items-center justify-center rounded-[5px] border border-edge hover:bg-panel-hover hover:text-foreground disabled:opacity-40";
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-subtle">{label}</span>
      <button onClick={() => onChange((v) => Math.max(min, v - 1))} disabled={value <= min}
        className={btn} title={`Fewer ${noun}`} data-testid={`${testId}-dec`}>
        <Minus size={10} />
      </button>
      <span className="w-4 text-center text-foreground tabular-nums" data-testid={testId}>{value}</span>
      <button onClick={() => onChange((v) => Math.min(max, v + 1))} disabled={value >= max}
        className={btn} title={`More ${noun}`} data-testid={`${testId}-inc`}>
        <Plus size={10} />
      </button>
    </div>
  );
};

// "red" first so a single lesion mask keeps its long-standing default color
// (SMALL-FIXES item 45 era); subsequent masks cycle through the rest so
// multiple loaded lesions stay visually distinguishable (item 96).
const LESION_CMAP_PALETTE = ["red", "blue", "green", "warm", "cool", "winter"];
const ROI_CMAP_PALETTE = ["green", "blue", "winter", "plasma", "viridis", "warm"];
// "jet" first so the FIRST activation map loaded gets it (SMALL-FIXES 47);
// subsequent maps cycle through the rest. Diverging-only (item 96) — no
// clearly-sequential single-hue maps (hot/inferno/actc), since activation
// maps are signed stat data, not intensity.
const ACTIVATION_CMAP_PALETTE = ["jet", "warm", "cool", "turbo", "plasma", "viridis"];
// TRACT_RGB_PALETTE / MESH_EXTS / TRACT_CLIENT_MAX_BYTES moved to hooks/useTracts.js.

// Pseudo-layer id for the in-progress scratch drawing, so it can be picked for
// the retinotopy deficit analysis without first being saved as a lesion layer.
// Deliberately not a valid niivue volume id: every lookup routes it to
// getDrawingAsVolume() instead of getVolume(), and a real layer can never
// collide with it.
const DRAWING_LESION_ID = "__drawing__";

// Collapsed sidebar: the icon rail's group breaks (after Volumes, after
// Analysis) and the width of a section peeked from it.
const RAIL_BREAKS = new Set(["section-tracts", "section-longitudinal"]);
const RAIL_PEEK_WIDTH = 300;
// Below this viewport width (px) the sidebar shows as the icon rail by itself.
const NARROW_VIEWPORT_PX = 760;

// Sidebar resize: 400px is the original fixed width, kept as the default.
// MIN is the narrowest the sidebar's controls still fit (inbox 2 Nov asked
// for a much smaller minimum; it was 260). MAX bounds how much of a wide
// window it can take; at the window's 560px minimum (electron.js) a wide
// sidebar leaves the viewer narrow, which the user can drag back.
const DEFAULT_SIDEBAR_WIDTH = 400;
const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 480;
const SIDEBAR_WIDTH_STORAGE_KEY = "mrlatte-sidebar-width";
const clampSidebarWidth = (w) => Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, w));

export default function Dashboard() {
  const { theme, setTheme, appearance, setAppearance } = useTheme();
  // Module store entry point. `ok !== true` means the backend never answered —
  // the "modules absent" dot must NOT light up in that case (see ModuleGate).
  const {
    openStore, modules: manifestModules, ok: modulesOk, loading: modulesLoading, capabilities: moduleCaps,
    installing: modulesInstalling,
  } = useModules();
  // While a module installs, the store icon (sidebar header and collapsed
  // rail) carries a turning ring (inbox 29 Oct). Static under reduced motion.
  const installingTitle = modulesInstalling > 0
    ? ` · installing ${modulesInstalling} module${modulesInstalling === 1 ? "" : "s"}…` : "";
  const installingRing = modulesInstalling > 0 && (
    <span aria-hidden="true" data-testid="module-store-installing"
      className="pointer-events-none absolute inset-0.5 rounded-full border-2 border-crema-line border-t-crema motion-safe:animate-spin" />
  );
  // The MNI152 template is a module like any other and can be removed.
  const templateMissing = modulesOk === true && moduleCaps?.template === false;
  const modulesAbsent = modulesOk === true
    && manifestModules.some((m) => (m.type || "data") === "data" && !m.installed);
  const viewerRef = useRef(null);
  const bensonVfMap2dRef = useRef(null);
  const wmVfMap2dRef = useRef(null);
  const [viewerReady, setViewerReady] = useState(false);
  // The viewer's first base load failed: the splash closes on that too (the
  // viewer shows why) instead of waiting out its safety timeout.
  const [baseLoadFailed, setBaseLoadFailed] = useState(false);
  // The toolbar docked as a vertical strip goes to two columns when its tools
  // don't fit (lib/toolbarCrowding.js). One ref callback for the app's life.
  const toolbarCrowdingRef = useRef(crowdingRef()).current;
  // Desktop app: the first window opened small for the loading screen; it
  // grows to full size now (electron.js growToFull) — also when the first base
  // load failed, so the viewer's error shows instead of a small window for 20 s.
  useEffect(() => { if (viewerReady || baseLoadFailed) window.mrlatte?.appReady?.(); }, [viewerReady, baseLoadFailed]);
  // Preferences ▸ Notifications ▸ Tell me about new versions (lib/updateCheck.js):
  // once the viewer is up, and again whenever the switch is turned on.
  const updateCheckOn = usePrefSelector("updateCheck", (v) => v);
  useEffect(() => { if (updateCheckOn && viewerReady) checkForUpdate(); }, [updateCheckOn, viewerReady]);
  // Panel chrome: collapsing hides the sidebar/topbar visually (width/height
  // squeezed to 0 via CSS) but keeps their contents mounted, so section
  // open/closed state and in-progress panel inputs (measurements, drawing,
  // etc.) survive a collapse/expand cycle.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [topbarCollapsed, setTopbarCollapsed] = useState(false);
  // Narrow window (or high zoom): show the sidebar as the icon rail on its own,
  // without touching the saved `sidebarCollapsed` preference (it goes into
  // workspaces). Expanding it while narrow is honoured until the width crosses
  // the threshold again. Everything about the sidebar's visibility reads
  // `effectiveSidebarCollapsed`.
  const [narrowViewport, setNarrowViewport] = useState(() => window.innerWidth < NARROW_VIEWPORT_PX);
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const effectiveSidebarCollapsed = sidebarCollapsed || (narrowViewport && !narrowExpanded);
  useEffect(() => {
    let narrow = window.innerWidth < NARROW_VIEWPORT_PX;
    const onResize = () => {
      const now = window.innerWidth < NARROW_VIEWPORT_PX;
      if (now === narrow) return;
      narrow = now;
      setNarrowViewport(now);
      setNarrowExpanded(false);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Sidebar width: a per-machine UI preference (localStorage), deliberately
  // NOT part of the workspace save file. Clamp on load in case the value was
  // saved on a wider window/display than this one.
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    try {
      const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
      const parsed = raw != null ? Number(raw) : NaN;
      return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : DEFAULT_SIDEBAR_WIDTH;
    } catch (_e) {
      return DEFAULT_SIDEBAR_WIDTH;
    }
  });
  const [sidebarDragging, setSidebarDragging] = useState(false);
  // Stale-closure guard (CLAUDE.md §6): the pointer handlers below are
  // registered once per drag via setPointerCapture and must read the latest
  // width/drag-start through a ref, not the value closed over at pointerdown.
  const sidebarWidthRef = useRef(sidebarWidth);
  useEffect(() => { sidebarWidthRef.current = sidebarWidth; }, [sidebarWidth]);
  const sidebarDragStartRef = useRef(null); // { startX, startWidth } while dragging
  const sidebarDragRafRef = useRef(null);
  const sidebarPendingWidthRef = useRef(null);

  const persistSidebarWidth = useCallback((w) => {
    try { window.localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(w)); }
    catch (_e) { /* storage unavailable */ }
  }, []);

  const handleSidebarHandlePointerDown = useCallback((e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    sidebarDragStartRef.current = { startX: e.clientX, startWidth: sidebarWidthRef.current };
    sidebarPendingWidthRef.current = sidebarWidthRef.current;
    setSidebarDragging(true);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_e) { /* unsupported */ }
    e.preventDefault(); // don't let the drag select page text
  }, []);

  const handleSidebarHandlePointerMove = useCallback((e) => {
    const start = sidebarDragStartRef.current;
    if (!start) return;
    const next = clampSidebarWidth(start.startWidth + (e.clientX - start.startX));
    sidebarPendingWidthRef.current = next;
    // Throttle React state updates to animation frames during the drag.
    if (sidebarDragRafRef.current == null) {
      sidebarDragRafRef.current = requestAnimationFrame(() => {
        sidebarDragRafRef.current = null;
        setSidebarWidth(sidebarPendingWidthRef.current);
      });
    }
  }, []);

  const endSidebarDrag = useCallback((e) => {
    if (!sidebarDragStartRef.current) return;
    try { e.currentTarget.releasePointerCapture?.(e.pointerId); } catch (_e) { /* unsupported */ }
    if (sidebarDragRafRef.current != null) {
      cancelAnimationFrame(sidebarDragRafRef.current);
      sidebarDragRafRef.current = null;
    }
    // Apply the final width directly rather than trusting the queued rAF
    // above — rAF does not fire while the window/pane is backgrounded, and
    // the drag must still land its last position when that happens.
    const finalWidth = sidebarPendingWidthRef.current ?? sidebarWidthRef.current;
    setSidebarWidth(finalWidth);
    persistSidebarWidth(finalWidth);
    sidebarDragStartRef.current = null;
    sidebarPendingWidthRef.current = null;
    setSidebarDragging(false);
  }, [persistSidebarWidth]);

  const handleSidebarHandleDoubleClick = useCallback(() => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    persistSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
  }, [persistSidebarWidth]);

  const handleSidebarHandleKeyDown = useCallback((e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const STEP = 16;
    const next = clampSidebarWidth(sidebarWidthRef.current + (e.key === "ArrowRight" ? STEP : -STEP));
    setSidebarWidth(next);
    persistSidebarWidth(next);
  }, [persistSidebarWidth]);

  // The container-resize ResizeObserver inside NiivueViewer already reacts
  // to the sidebar's width changing (same path collapse/expand uses), but it
  // debounces the actual pixel resize through two requestAnimationFrame
  // calls, which don't run in some backgrounded/headless contexts. Force it
  // directly after every committed width change (drag ticks, drag end,
  // double-click reset, arrow-key steps) so the canvas never shows a
  // stretched or stale frame.
  useLayoutEffect(() => {
    viewerRef.current?.forceResizeCanvas?.();
  }, [sidebarWidth]);

  // Force the col-resize cursor for the whole page during a drag — pointer
  // capture keeps move/up events routed to the handle, but cursor rendering
  // still follows whatever's visually under the pointer (e.g. the NiiVue
  // canvas) unless we override it here.
  useEffect(() => {
    if (!sidebarDragging) return;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };
  }, [sidebarDragging]);
  // Controlled open/closed state for the two sections the mask-edit workflow
  // drives programmatically (handleUserEdit closes Load-Mask and opens Draw).
  // Every other SidebarSection stays uncontrolled via defaultOpen.
  const [lesionSectionOpen, setLesionSectionOpen] = useState(false);
  const [drawingSectionOpen, setDrawingSectionOpen] = useState(false);
  const [tractDissectSectionOpen, setTractDissectSectionOpen] = useState(false);
  // Report section (inbox 2 Nov) and the lesion it is set to. A lesion card's
  // Report button opens it with that lesion chosen (openReportFor).
  const [reportSectionOpen, setReportSectionOpen] = useState(false);
  const [reportLesionId, setReportLesionId] = useState("");
  const [tractSectionOpen, setTractSectionOpen] = useState(false);
  const [tractAutoExpandId, setTractAutoExpandId] = useState(null);
  const [lnmSectionOpen, setLnmSectionOpen] = useState(false);
  const [activationSectionOpen, setActivationSectionOpen] = useState(false);
  const [activationAutoExpandId, setActivationAutoExpandId] = useState(null);

  const scrollSectionIntoView = (testId) => {
    requestAnimationFrame(() => {
      document.querySelector(`[data-testid="${testId}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  // Item 105: "toggle all sections" registry — every SidebarSection under the
  // provider below self-registers, so the header button can both read how many
  // are open and drive all of them at once (works for the uncontrolled ones and
  // the two controlled ones above alike). See components/SidebarSection.jsx.
  const {
    ctx: sidebarSectionsCtx,
    openCount: openSectionCount,
    setAll: setAllSectionsOpen,
    sections: sidebarSections,
  } = useSidebarSectionsController();
  // Collapsed sidebar = an icon rail. Clicking an icon "peeks" that section:
  // the (still mounted) sidebar shows just it, as a panel over the viewer.
  // Pin puts the full sidebar back; Close or Esc returns to the rail.
  const [railPeek, setRailPeek] = useState(null);
  // Focus/presentation mode hides sidebar + topbar + info/status bars at once,
  // restoring the previous collapse state on exit.
  const [focusMode, setFocusMode] = useState(false);
  const peeking = effectiveSidebarCollapsed && !focusMode && !!railPeek;
  const peekSection = peeking ? sidebarSections.find((s) => s.testId === railPeek) : null;
  const PeekIcon = peekSection?.icon;
  useEffect(() => {
    if (!effectiveSidebarCollapsed || focusMode) setRailPeek(null);
  }, [effectiveSidebarCollapsed, focusMode]);
  // A peek ending puts the panel back into the layout at its peek width; with
  // the width transition on, it then squeezed the viewer while shrinking to the
  // rail (the canvas shrank and jittered). So a peek opening or closing never
  // animates; only the user's own expand / collapse turns the transition back on.
  const [peekWas, setPeekWas] = useState(peeking);
  const [sidebarAnimates, setSidebarAnimates] = useState(true);
  if (peekWas !== peeking) { setPeekWas(peeking); setSidebarAnimates(false); }
  // The user's own expand / collapse: they write the preference, and an expand
  // also overrides the automatic narrow-window rail.
  const expandSidebar = () => { setSidebarCollapsed(false); setNarrowExpanded(true); setRailPeek(null); setSidebarAnimates(true); };
  // A lesion card's Report button: choose the lesion, open the Report section
  // and bring it into view (expanding the sidebar first if it was folded).
  const openReportFor = (lesionId) => {
    setReportLesionId(lesionId);
    setReportSectionOpen(true);
    if (effectiveSidebarCollapsed) expandSidebar();
    setTimeout(() => {
      document.querySelector('[data-testid="section-report"]')?.scrollIntoView({ block: "start", behavior: "smooth" });
    }, 180);
  };
  const collapseSidebar = () => { setSidebarCollapsed(true); setNarrowExpanded(false); setSidebarAnimates(true); };
  useEffect(() => {
    if (!peeking) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setRailPeek(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [peeking]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  useEffect(() => {
    if (!showShortcuts) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setShowShortcuts(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showShortcuts]);
  const [showPreferences, setShowPreferences] = useState(false);
  // Ctrl+K / Cmd+K: the command palette.
  const [showPalette, setShowPalette] = useState(false);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowPalette((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The home screen (a plain start): gone once dismissed or any scan loads.
  const [homeDismissed, setHomeDismissed] = useState(false);
  const dismissHome = useCallback(() => setHomeDismissed(true), []);
  // One screenshot path for the S key, the toolbar button and the menu: flash,
  // save, then the corner thumbnail. Through a ref, so the keymap registered
  // at mount always calls the current one.
  const takeScreenshotRef = useRef(null);
  takeScreenshotRef.current = () => {
    viewerRef.current?.fxFlash?.();
    viewerRef.current?.saveScreenshot({ caption: baseLabelRef.current, onSaved: showScreenshotToast });
  };
  // Shift+S: the same, with the choices in ScreenshotOptionsDialog. The
  // crosshair is changed for the capture only (it is read back synchronously)
  // and put back straight after.
  const [showShotOptions, setShowShotOptions] = useState(false);
  const takeScreenshotWith = ({ crosshair: withCross, colour, caption: withCaption, coords }) => {
    const v = viewerRef.current;
    const nv = v?.getNiivue?.();
    const saved = nv ? { w: nv.opts.crosshairWidth, c: nv.opts.crosshairColor, s3: nv.opts.show3Dcrosshair } : null;
    if (nv) {
      if (!withCross) { nv.opts.crosshairWidth = 0; nv.opts.show3Dcrosshair = false; }
      else {
        if (!nv.opts.crosshairWidth) { nv.opts.crosshairWidth = nv.opts.__crosshairWidthSaved || 1; nv.opts.show3Dcrosshair = true; }
        if (CROSSHAIR_RGBA[colour]) nv.opts.crosshairColor = CROSSHAIR_RGBA[colour];
      }
    }
    const mm = crosshairMM; // state declared further down; read when the dialog fires
    const where = coords && mm ? ` · MNI ${mm.map((x) => x.toFixed(1)).join(", ")}` : "";
    try {
      v?.fxFlash?.();
      v?.saveScreenshot({ caption: `${baseLabelRef.current}${where}`, noCaption: !withCaption, onSaved: showScreenshotToast });
    } finally {
      if (nv && saved) {
        nv.opts.crosshairWidth = saved.w;
        nv.opts.crosshairColor = saved.c;
        nv.opts.show3Dcrosshair = saved.s3;
        nv.drawScene();
      }
    }
  };
  // Preferences ▸ Transparency / Performance mode, applied to the window.
  useWindowLook();
  // Preferences ▸ Sidebar: a custom section order drops the group headings
  // (they no longer describe it) and the rail's group breaks.
  const [sectionOrderNow] = usePreference("sectionOrder");
  const [leftOutNow] = usePreference("hiddenSections");
  const customOrder = sectionOrderNow.length > 0;
  // The sections glide to their new places when the order changes.
  const sectionsNavRef = useRef(null);
  useFlipReorder(sectionsNavRef, `${sectionOrderNow.join()}|${leftOutNow.join()}`);
  // The inspector panel (lib/inspector.js): the open layers' full cards, on
  // the right, in the order of `inspected` ([{ id, kind }]); each card is
  // portalled into its own slot there.
  const [inspectorOn] = usePreference("inspectorPanel");
  const [inspected, setInspected] = useState([]);
  const [inspectorSlots, setInspectorSlots] = useState({});
  const [inspectorFold, setInspectorFold] = useState({ open: true, n: 0 });
  const inspectorSlotRefs = useRef({});
  const inspectorSlotRef = (id) => inspectorSlotRefs.current[id]
    || (inspectorSlotRefs.current[id] = (el) => setInspectorSlots((m) => (m[id] === el ? m : { ...m, [id]: el })));
  const openInInspector = useCallback((id, kind) => setInspected((l) => (l.some((x) => x.id === id) ? l : [...l, { id, kind }])), []);
  const inspectorCtx = useMemo(() => ({
    enabled: inspectorOn,
    isOpen: (id) => inspected.some((x) => x.id === id),
    toggle: (id, kind) => setInspected((l) => (l.some((x) => x.id === id) ? l.filter((x) => x.id !== id) : [...l, { id, kind }])),
    open: openInInspector,
    close: (id) => setInspected((l) => l.filter((x) => x.id !== id)),
    slotFor: (id) => inspectorSlots[id] || null,
    foldAll: inspectorFold,
  }), [inspectorOn, inspected, inspectorSlots, inspectorFold, openInInspector]);
  // Moved panels in this preset's layout: the sidebar's top row then offers to
  // put every one back (owner, inbox 25 Nov).
  const [movablePanelsOn] = usePreference("movablePanels");
  const [activePresetNow] = usePreference("activePreset");
  // Only what the dashboard needs from the layouts (a drop re-renders the
  // docks, not the whole dashboard): moved at all, and the sections moved.
  const layoutNow = usePrefSelector("panelLayouts", (all) => {
    const t = treeOf(all, activePresetNow || "default");
    const kinds = placedKinds(t);
    return `${kinds.length || t.toolbar ? 1 : 0}|${kinds.filter((k) => k.startsWith("section-")).sort().join(",")}`;
  });
  const [movedFlag, movedSections] = layoutNow.split("|");
  const panelsMoved = movablePanelsOn && movedFlag === "1";
  // A sidebar group whose every section is docked or floating has no heading
  // left to show (its sections are rows under "Docked").
  const [movableSectionsOn] = usePreference("movableSections");
  const groupAway = (group) => movablePanelsOn && movableSectionsOn && SECTIONS.filter((x) => x.group === group)
    .every((x) => movedSections.split(",").includes(x.id));
  // With every section docked or floating the sidebar holds only their rows:
  // it narrows so the docks and the viewer get the room.
  const sidebarShownWidth = ["Volumes", "Analysis", "Reference"].every(groupAway) ? Math.min(sidebarWidth, 280) : sidebarWidth;
  const [panelsLocked] = usePreference("panelsLocked");
  const [savedLayouts] = usePreference("savedLayouts");
  // Locked: grips show no drag cursor (index.css).
  useEffect(() => {
    if (panelsLocked) document.documentElement.setAttribute("data-panels-locked", "");
    else document.documentElement.removeAttribute("data-panels-locked");
  }, [panelsLocked]);
  const undockAll = () => {
    const { [getPref("activePreset") || "default"]: _gone, ...rest } = getPref("panelLayouts") || {};
    writePref("panelLayouts", rest);
  };
  // Preferences > Viewer > Readout, and the sidebar's header buttons.
  const [readoutMode] = usePreference("readout");
  const [headerButtons] = usePreference("headerButtons");
  // The toolbar docked left or right: a strip of icons, or wider with names.
  const [toolbarExpanded, setToolbarExpanded] = usePreference("toolbarExpanded");
  // Holding Ctrl shows each button's single-key shortcut (the keymap below).
  useShortcutHints({
    '[data-testid="slice-mode-axial"]': "1", '[data-testid="slice-mode-coronal"]': "2",
    '[data-testid="slice-mode-sagittal"]': "3", '[data-testid="crosshair-toggle"]': "C",
    '[data-testid="focus-mode-toggle"]': "F", '[data-testid="screenshot-button"]': "S",
    '[data-testid="drag-mode-toggle"]': "W", '[data-testid="section-drawing-toggle"]': "D",
    '[data-testid="rail-section-drawing"]': "D", '[data-testid="shortcuts-help-toggle"]': "?",
  });
  // Viewer view state (pushed to NiiVue via effects below; persisted to workspace).
  // Start-up values from Preferences (lib/preferences.js); the toolbar changes them for the session.
  const [radiological, setRadiological] = useState(() => getPref("startRadiological"));
  // Sagittal tiles: nose to the right (default) or to the left.
  const [sagittalNoseLeft, setSagittalNoseLeft] = useState(false);
  // Viewer background: black (default, for reading scans) or white (for
  // figures and screenshots). Independent of the app's light/dark theme.
  const [whiteBackground, setWhiteBackground] = useState(() => getPref("startWhiteBackground"));
  const [orientationLabels, setOrientationLabels] = useState(true);
  // Right-drag mode toggle: "windowing" (default) | "zoom" | "pan". Left-click
  // is ALWAYS crosshair (when not drawing) and isn't controlled by this state
  // anymore — see NiivueViewer's setDragMode, which now configures the RIGHT
  // mouse button only. (Kept the variable name "dragMode" for continuity with
  // the workspace-save format and existing call sites — only its target
  // button and default value changed.)
  const [dragMode, setDragMode] = useState("windowing"); // windowing | zoom | pan
  // Measurements (distance/angle list) + midline landmark. Owned here so they
  // survive the Measurements section collapsing and can be persisted.
  const [measurements, setMeasurements] = useState([]);
  const [landmark, setLandmark] = useState(null);
  // Crosshair "pins": labeled probe points that snapshot the value at that
  // voxel across every visible layer at the moment they're dropped.
  const [pins, setPins] = useState([]);
  // Bumped by Clear All so result-holding panels (Create ROI, Lesion Network
  // Mapping) can reset their own local cards — the viewer removes their overlay
  // volumes but doesn't own their panel state.
  const [clearNonce, setClearNonce] = useState(0);
  // Set by the "D" shortcut, consumed once by DrawingPanel (see its prop docs).
  const [drawTogglePending, setDrawTogglePending] = useState(false);
  // Item 5: name to prefill Draw Mask's save-name box with when handleUserEdit
  // re-opens a saved lesion for editing. editNonce bumps on every Edit click
  // (even re-editing the same name) so DrawingPanel's effect re-fires.
  const [editingSaveName, setEditingSaveName] = useState("");
  const [editNonce, setEditNonce] = useState(0);
  // The edited layer's look (colour map, opacity, ranges), applied by the next
  // Draw mask save so the saved layer looks like the one edited (inbox 29 Oct).
  // Consumed by that save; dropped by Clear all.
  const editingStyleRef = useRef(null);
  const [sliceType, setSliceType] = useState(() => getPref("startLayout"));
  // Drawing tool state — lifted here from DrawingPanel so Dashboard can show
  // the 4th erase button in the topbar and pass the canvas label to NiivueViewer.
  const [drawingActive, setDrawingActive] = useState(false);
  const [activeTool, setActiveTool] = useState("pen"); // "pen" | "brush"
  // Brush mode: overall default is "2D"; switching sliceType then
  // auto-switches it ("3D" for multiplanar/asymmetric, "2D" for single-slice
  // views — see the sliceType effect below). The user can also override it
  // manually via DrawingPanel's 2D/3D toggle.
  const [brushMode, setBrushMode] = useState("2D");
  const [crosshair, setCrosshair] = useState(() => getPref("startCrosshair"));
  const [crosshairWidth, setCrosshairWidth] = useState(() => getPref("crosshairWidth"));
  const [crosshairColor, setCrosshairColor] = useState(() => getPref("crosshairColor"));
  const [showCrosshairSettings, setShowCrosshairSettings] = useState(false);
  const [showClipSettings, setShowClipSettings] = useState(false);
  const crosshairSettingsRef = useRef(null);
  const clipSettingsRef = useRef(null);
  useClickOutside(crosshairSettingsRef, () => setShowCrosshairSettings(false), showCrosshairSettings);
  // Toolbar "More" menu: the less-used actions, closed by an outside click or Esc.
  const [showMore, setShowMore] = useState(false);
  const moreRef = useRef(null);
  useClickOutside(moreRef, () => setShowMore(false), showMore);
  useEffect(() => {
    if (!showMore) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setShowMore(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showMore]);
  // Item 102 (6e): don't auto-close the clip popover for a right-click/
  // right-drag on the 3D render tile — that gesture rotates the camera (6c)
  // and the whole point is to watch the az/el sliders track it live (6d)
  // while the popover stays open. The crosshair popover above keeps the
  // original unconditional auto-close. canvasWrapperRef/viewerRef are refs
  // (stable identity, declared elsewhere in this component) read only when
  // this callback actually runs — safe regardless of their declaration
  // order relative to this line.
  const clipPopoverShouldIgnore = useCallback((e) => {
    if (e.button !== 2) return false;
    const el = canvasWrapperRef.current;
    if (!el || !el.contains(e.target)) return false;
    const nv = viewerRef.current?.getNiivue?.();
    if (!nv) return false;
    const rect = el.getBoundingClientRect();
    const dpr = nv.uiData?.dpr || window.devicePixelRatio || 1;
    const x = (e.clientX - rect.left) * dpr;
    const y = (e.clientY - rect.top) * dpr;
    try { return nv.inRenderTile(x, y) !== -1; } catch (_e) { return false; }
  }, []);
  useClickOutside(clipSettingsRef, () => setShowClipSettings(false), showClipSettings, clipPopoverShouldIgnore);
  // Item 102 (6a): clipEnabled owns on/off; clipDepth is now a pure -0.6..0.6
  // value with no "off" sentinel encoded in it, so depth/az/el keep their
  // values across an on/off toggle (previously 0.6 meant "off" AND "max
  // depth" simultaneously, which couldn't preserve a depth setting once
  // disengaged).
  const [clipEnabled, setClipEnabled] = useState(false);
  // Global tractography
  // render controls (geometry/lighting/thickness/slab/display-fraction),
  // pushed to the viewer below via setTractRenderOptions — a uniform-only
  // patch that never rebuilds a buffer.
  const [tractRender, setTractRender] = useState(DEFAULT_TRACT_RENDER);
  const [clipDepth, setClipDepth] = useState(0);
  const [clipAz, setClipAz] = useState(0);
  const [clipEl, setClipEl] = useState(0);
  const [baseLabel, setBaseLabel] = useState(BASE_VOLUME.name);
  // Desktop-only full path of a custom base image (item 13's hover tooltip);
  // null for the bundled MNI152 template and in the browser build, where no
  // real filesystem path is obtainable from a File object.
  const [baseFullPath, setBaseFullPath] = useState(null);
  // Recent scans (home screen): a base with a path on disk is recorded, with
  // a small picture of it, once it has drawn. Loading one also ends the home screen.
  useEffect(() => {
    if (!baseFullPath) return undefined;
    setHomeDismissed(true);
    if (!window.mrlatte?.addRecent) return undefined;
    const t = setTimeout(() => {
      window.mrlatte.addRecent(baseFullPath, baseFullPath.split(/[\\/]/).pop(), viewerRef.current?.getThumbnail?.());
    }, 900);
    return () => clearTimeout(t);
  }, [baseFullPath]);
  // Lesion QC (idea-inbox request): mni=true only for the default MNI152
  // template — a replaced base (custom upload, DICOM) is native-space, where
  // lqtpy's brain-mask checks would false-alarm on every drawing. Mirrors
  // DrawingPanel's own identical mni check (baseName === BASE_VOLUME.name).
  // ...or any base that sits exactly on a standard MNI template grid
  // (lib/mniGrid.js), so the user's own copy of a template keeps the checks on.
  const [baseOnMniGrid, setBaseOnMniGrid] = useState(false);
  const lesionQcMni = baseLabel === BASE_VOLUME.name || baseOnMniGrid;
  // Details dialog for the idle-drawing QC warning's "Details" button — see
  // useLesionQcIdle below. Read-only: just shows what QC found.
  const [qcIdleDetails, setQcIdleDetails] = useState(null);
  // NIfTI header viewer: { name, hdr } of the layer whose header is open, or
  // null. Opened from the header button on any layer card (via
  // NiftiHeaderContext). The base row's id is always "mni152", whatever scan
  // is loaded, and the base is always niivue's volumes[0].
  const [headerTarget, setHeaderTarget] = useState(null);
  const showLayerHeader = useCallback((layer) => {
    const vol = layer.id === "mni152"
      ? viewerRef.current?.getNiivue?.()?.volumes?.[0]
      : viewerRef.current?.getVolume?.(layer.id);
    if (!vol?.hdr) {
      toast.info("No header to show", { description: "This layer isn't loaded yet." });
      return;
    }
    setHeaderTarget({ name: layer.fullPath || layer.name, hdr: vol.hdr });
  }, []);
  const { notifyDrawChange: notifyLesionQcDrawChange, idleWarning: qcIdleWarning, live: qcLive } = useLesionQcIdle({
    viewerRef, active: drawingActive, mni: lesionQcMni,
  });
  // lqtpy 0.8.0+: quality notes offer "Preview fix" (FixPreviewBar).
  const fixPlanOk = useLqtpyFeature("qc.fix_plan", drawingActive);
  // A preview describes the drawing as it was: drop it when drawing stops.
  useEffect(() => { if (!drawingActive) cancelFixPreview(); }, [drawingActive]);
  // Live lesion stats while drawing (lib/drawingStats.js), worked out shortly
  // after each change; `scheduleDrawStats` is stable for the draw-change
  // handler below (empty deps), so it reads the switches through a ref.
  const [liveStatsOn] = usePreference("liveLesionStats");
  const [drawStats, setDrawStats] = useState(null);
  const drawStatsTimerRef = useRef(null);
  const liveStatsActiveRef = useRef(false);
  liveStatsActiveRef.current = drawingActive && liveStatsOn;
  const scheduleDrawStats = useRef(() => {
    clearTimeout(drawStatsTimerRef.current);
    if (!liveStatsActiveRef.current) return;
    drawStatsTimerRef.current = setTimeout(() => {
      setDrawStats(liveStatsActiveRef.current ? viewerDrawingStats(viewerRef.current?.getNiivue?.()) : null);
    }, 150);
  }).current;
  useEffect(() => {
    if (drawingActive && liveStatsOn) scheduleDrawStats();
    else { clearTimeout(drawStatsTimerRef.current); setDrawStats(null); }
  }, [drawingActive, liveStatsOn, scheduleDrawStats]);
  useEffect(() => () => clearTimeout(drawStatsTimerRef.current), []);
  // 4D frame stepper state — { frame, nFrames }. nFrames stays 1 for a plain
  // 3D base volume, which is what keeps FrameStepper (and the ArrowLeft/
  // ArrowRight capture-phase claim below) inert for the common case.
  const [frameInfo, setFrameInfo] = useState({ frame: 0, nFrames: 1 });
  // Live mirror of baseLabel for the (empty-deps) keyboard-shortcuts map.
  const baseLabelRef = useRef(baseLabel);
  useEffect(() => { baseLabelRef.current = baseLabel; }, [baseLabel]);
  // Window / taskbar title: the scan on screen (a custom base is named by its
  // file), e.g. "MNI152 Template – MRLatte".
  useEffect(() => {
    const name = baseFullPath ? baseFullPath.split(/[\\/]/).pop() : baseLabel;
    document.title = `${name || baseLabel} – MRLatte`;
  }, [baseLabel, baseFullPath]);
  // Live mirror of sliceType for the (empty-deps) keyboard-shortcuts map.
  const sliceTypeRef = useRef("multiplanar");
  useEffect(() => { sliceTypeRef.current = sliceType; }, [sliceType]);
  const [baseVisible, setBaseVisible] = useState(true);
  // DICOM import: series picker + staged progress (upload → convert → load).
  const [dicomJob, setDicomJob] = useState(null);       // { jobId, series }
  const [loadedSeriesId, setLoadedSeriesId] = useState(null); // highlights the loaded series row
  const [dicomProgress, setDicomProgress] = useState(null); // { stage, loaded, total, files, since }: lib/dicomProgress.js
  const [dicomDownload, setDicomDownload] = useState(null); // { jobId, seriesId, name } of the loaded series
  const [baseOpacity, setBaseOpacity] = useState(1.0);
  const [baseColormap, setBaseColormap] = useState("gray");
  // Base colormap reversed (BaseVolumeSection's "invert"). Re-applied whenever
  // the base changes, since a newly loaded volume starts un-inverted.
  const [baseColormapInvert, setBaseColormapInvert] = useState(false);
  const [baseColorbarOn, setBaseColorbarOn] = useState(false);
  const [baseOverlayMeta, setBaseOverlayMeta] = useState({});

  // Asymmetric layout (1 large + 3 small side views). When asymmetric=true,
  // `largeSlice` is the slice key currently in the big slot. Double-clicking
  // a side view swaps it into the big slot.
  const [asymmetric, setAsymmetric] = useState(false);
  // Several 2D views at once: per-view figures go on the views themselves.
  const multiView = asymmetric || sliceType === "multiplanar";
  // Mosaic strip (sliceType "mosaic"): orientation, tile count and the mm
  // between tiles. Scroll over the strip slides it through the volume;
  // Shift+scroll changes the gap (wheel handler below).
  const [mosaicAxis, setMosaicAxis] = useState("A");
  const [mosaicCount, setMosaicCount] = useState(5); // slices per row
  const [mosaicRows, setMosaicRows] = useState(1);
  const [mosaicGap, setMosaicGap] = useState(10);
  const [largeSlice, setLargeSlice] = useState("axial");
  // Refs mirror asymmetric/largeSlice for the empty-deps `shortcuts` memo, which
  // captures state at first render and must read live values via refs.
  const asymmetricRef = useRef(false);
  useEffect(() => { asymmetricRef.current = asymmetric; }, [asymmetric]);
  const largeSliceRef = useRef("axial");
  useEffect(() => { largeSliceRef.current = largeSlice; }, [largeSlice]);

  // Overlay metadata cache: id → {globalMin, globalMax, calMin, calMax, hasZeroVoxels, ignoreZeroVoxels}
  // Populated whenever an overlay is loaded / its thresholds change. Used to drive
  // the per-layer threshold UI and the ColorBarStack on the viewer.
  const [overlayMeta, setOverlayMeta] = useState({});

  // Ref attached to the canvas wrapper div for the non-passive wheel listener.
  // Plain scroll = slice navigation (NiiVue native); Ctrl+scroll = zoom.
  const canvasWrapperRef = useRef(null);

  // Per-activation-layer atlas selection for region-name lookups in the
  // crosshair info bar. Map: layerId → atlasId (one of STANDARD_ATLASES.id).
  const [layerLabelAtlas, setLayerLabelAtlas] = useState({});

  // Retinotopy overlay state
  const initRetState = useMemo(() => {
    const s = {};
    for (const l of ALL_RETINOTOPY_LAYERS) s[l.id] = { visible: false, opacity: l.opacity, colormap: l.colormap };
    return s;
  }, []);
  const [retState, setRetState] = useState(initRetState);

  // Lesion-aware retinotopy legend state. selectedLesionIds drives both the
  // polar wheel and eccentricity bar (one picker, two legends). Each legend
  // has its own threshold mode ("any" | "min") + min-voxel count. retAtlasTick
  // bumps whenever a retinotopy atlas (re)loads so the analysis useMemos
  // re-read viewerRef.current.getVolume — refs aren't reactive on their own.
  const [selectedLesionIds, setSelectedLesionIds] = useState(() => new Set());
  const [polarThresh, setPolarThresh] = useState({ mode: "any", min: 3 });
  const [eccenThresh, setEccenThresh] = useState({ mode: "any", min: 3 });
  const [eccenInverted, setEccenInverted] = useState(false);
  const [retAtlasTick, setRetAtlasTick] = useState(0);
  // Bumps on every draw-bitmap mutation, so the retinotopy analysis re-reads the
  // live scratch drawing (same sentinel role retAtlasTick plays for atlases).
  // Only bumped while the drawing is actually selected for analysis — otherwise
  // every brush stroke would re-run the full voxel loop for the real lesions too.
  const [drawVersion, setDrawVersion] = useState(0);
  const [lesionPickerOpen, setLesionPickerOpen] = useState(false);
  const [bensonViewMode, setBensonViewMode] = useState("2d");

  // ===== Standard atlases (from the registry) =====
  const { atlases: standardAtlases, refresh: refreshAtlases, reorder: reorderAtlases,
          openManager: openAtlasManager } = useAtlases();
  const resolveAtlas = useResolveAtlas();
  const { regions: atlasRegions, ensure: ensureAtlasRegions,
          clear: clearAtlasRegions } = useAtlasRegions();

  // Per-atlas view state. Seeded PER ID as atlases arrive, not once from a
  // constant: the list is dynamic now, so a useMemo(..., []) could never see an
  // atlas installed after mount, and every consumer indexing atlasState[a.id]
  // unguarded would throw on it.
  const [atlasState, setAtlasState] = useState({});
  const initAtlasState = useMemo(() => ({}), []);
  useEffect(() => {
    if (!standardAtlases.length) return;
    setAtlasState((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const a of standardAtlases) {
        if (!next[a.id]) {
          next[a.id] = { visible: false, opacity: a.opacity, colormap: a.colormap };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [standardAtlases]);

  // {atlasId: {value: name}} for the two SYNCHRONOUS hot paths below
  // (handleLocationChange runs inside a niivue callback, atlasLabelLookup
  // inside the cluster table's render). Mirrors the reactive `atlasRegions`
  // state through a ref — the pattern CLAUDE.md §6 requires for anything a
  // listener registered at mount has to read.
  // Per-atlas "show only these regions" allow-list: {atlasId: Set<value>}.
  // An empty/absent entry means every region is shown.
  const [atlasIsolate, setAtlasIsolate] = useState({});

  const atlasNamesRef = useRef({});
  useEffect(() => {
    const m = {};
    for (const [id, list] of Object.entries(atlasRegions)) m[id] = toNameMap(list);
    atlasNamesRef.current = m;
  }, [atlasRegions]);

  // User-uploaded layers (lesion / roi / activation / custom-atlas)
  const [userLayers, setUserLayers] = useState([]);
  // {volumeId: displayName} for the crosshair value bar (item 19). niivue names
  // each volume by its layer id (e.g. "lesion-1699…"), so the value bar showed
  // that raw id instead of the layer's real name; this maps it back. A ref, not
  // a dep, because handleLocationChange is a hot niivue callback (CLAUDE.md §6).
  const layerNamesRef = useRef({});
  // {volumeId: shown} for the same layers: their eye, not the live opacity,
  // which is 0 for a moment while a new layer fades in.
  const layerShownRef = useRef({});
  useEffect(() => {
    const m = {};
    const shown = {};
    for (const l of userLayers) { m[l.id] = l.name; shown[l.id] = l.visible !== false; }
    layerNamesRef.current = m;
    layerShownRef.current = shown;
  }, [userLayers]);
  // A layer added, removed, renamed or shown/hidden: refresh the readout's
  // value rows now rather than at the next crosshair move.
  const layerRowsKey = userLayers.map((l) => `${l.id}|${l.name}|${l.visible !== false}`).join(";");
  useEffect(() => {
    try { viewerRef.current?.getNiivue()?.createOnLocationChange(); } catch (_e) { /* no viewer yet */ }
  }, [layerRowsKey]);
  // Free-text notes (item 13), keyed by whatever id the layer/card uses —
  // one flat map shared by every section (base volume's "mni152", standard
  // atlas ids, retinotopy layer ids, and every user-uploaded layer/tract id)
  // since none of those id spaces collide. Session-only: not part of any
  // save/restore payload yet.
  const [layerNotes, setLayerNotes] = useState({});
  const handleNotesChange = (id, text) => setLayerNotes((p) => ({ ...p, [id]: text }));
  const userFileCache = useRef({});
  // Per-type palette cursor for addUserFile's colormap cycling (item 96).
  // MUST be a ref, not derived from userLayers.length: a multi-file upload
  // loop (`for (const f of files) await addUserFile(f, type)`, item 95) awaits
  // addUserFile before the next iteration, but React state doesn't flush
  // synchronously between awaits — every file in one batch would read the same
  // stale userLayers.length and get the SAME colormap. Incremented
  // synchronously inside addUserFile instead.
  const cmapCursor = useRef({ lesion: 0, activation: 0, roi: 0 });

  // Tract / mesh layers
  const [tractLayers, setTractLayers] = useState([]);
  const tractDirectionMap = useRef({});
  const [tractLoading, setTractLoading] = useState(null);   // { name, phase } | null
  const [tractLoadError, setTractLoadError] = useState(null); // { name, message } | null

  // Crosshair tracking
  const [crosshairMM, setCrosshairMM] = useState(null);
  const [crosshairVox, setCrosshairVox] = useState(null);
  const [crosshairLabels, setCrosshairLabels] = useState({});
  // List of {layerName, value} for all visible volumes at the current voxel
  const [crosshairValues, setCrosshairValues] = useState([]);

  const labelsDebounceRef = useRef(null);

  // Tracks which 2D view (axCorSag: 0=axial, 1=coronal, 2=sagittal) the user
  // last clicked or scrolled in, for orientation-aware arrow-key slice
  // stepping in Multi/Asymmetric layouts (single-view modes use the view
  // itself instead — see the shortcuts below). Defaults to axial. Mirrored
  // into state (only on actual change, not every event) so the active tile
  // can be highlighted without re-rendering on every scroll tick.
  const lastOrientationRef = useRef(0);
  const [activeOrientation, setActiveOrientation] = useState(0);

  // Threshold-slider histograms, computed lazily per layer id (full-volume
  // scan) the first time that layer's advanced panel is expanded.
  const [histograms, setHistograms] = useState({});
  const requestHistogram = useCallback((layerId) => {
    setHistograms((prev) => {
      if (prev[layerId]) return prev;
      const h = viewerRef.current?.getOverlayHistogram(layerId);
      return h ? { ...prev, [layerId]: h } : prev;
    });
  }, []);

  // Live "N voxels / X.XX mL visible" readout next to a layer's threshold
  // slider. Debounced (full-volume scan) so dragging the slider doesn't
  // trigger a scan on every tick — only once the drag settles.
  const [thresholdVolumes, setThresholdVolumes] = useState({});
  const thresholdVolumeTimers = useRef({});
  const scheduleThresholdVolume = useCallback((id, lo, hi, invert) => {
    clearTimeout(thresholdVolumeTimers.current[id]);
    thresholdVolumeTimers.current[id] = setTimeout(() => {
      const stats = viewerRef.current?.getOverlayThresholdVolume(id, lo, hi, invert);
      if (stats) setThresholdVolumes((prev) => ({ ...prev, [id]: stats }));
    }, 250);
  }, []);

  // ===== Location change → labels + voxel values =====
  const handleLocationChange = useCallback((data) => {
    if (!data) return;
    if (data.mm) setCrosshairMM([data.mm[0], data.mm[1], data.mm[2]]);
    if (data.vox) setCrosshairVox([data.vox[0], data.vox[1], data.vox[2]]);
    if (Number.isFinite(data.axCorSag) && data.axCorSag >= 0 && data.axCorSag <= 2) {
      if (lastOrientationRef.current !== data.axCorSag) {
        lastOrientationRef.current = data.axCorSag;
        setActiveOrientation(data.axCorSag);
      }
    }

    // niivue reports each volume's name as the URL basename (e.g.
    // 'benson14_polar_angle'). Map that back to the layer id we registered.
    //
    // Atlases resolve through the registry rather than the hand-written regex
    // this used to carry: that regex listed four ids and silently failed for
    // hcp1065, so the crosshair bar never named a white-matter tract. The
    // retinotopy layers keep their explicit mapping — they are not atlases and
    // are not in the registry.
    const canon = (rawName) => {
      if (!rawName) return rawName;
      if (rawName.includes("wang2015_maxprob")) return "wang2015_maxprob";
      if (rawName.includes("benson14_polar_angle")) return "benson_polar_angle";
      if (rawName.includes("benson14_eccentricity")) return "benson_eccentricity";
      if (rawName.includes("benson14_visual_areas")) return "benson_visual_areas";
      return resolveAtlas(rawName)?.id || rawName;
    };
    const labels = {};
    const nv = viewerRef.current?.getNiivue();
    // A layer smaller than the base has no value where the crosshair is
    // outside it (NiiVue would report its nearest edge voxel instead).
    const dimsByName = {};
    if (nv?.volumes) for (const vol of nv.volumes) dimsByName[vol.name] = vol.dimsRAS;
    const values = (data.values || []).filter((v) => insideGrid(v.vox, dimsByName[v.name]));
    const valueRows = [];
    // The sliders' crosshair markers read this straight away (not through the
    // debounce below): they move their own element once per frame.
    publishCrosshairValues(valuesByLayer(values, canon));

    // Item 19: the value bar showed a row for EVERY loaded volume, including
    // the retinotopy helper maps (benson/wm polar-angle + eccentricity) that
    // are auto-loaded invisibly at opacity 0 the moment a lesion exists — they
    // appeared as PolarAng0 / Eccen0 / wm_… noise. Skip any volume that is not
    // actually visible (opacity 0), keyed by the live niivue opacity so the
    // rule is uniform across user layers, atlases and retinotopy.
    const opacityByName = {};
    if (nv?.volumes) for (const vol of nv.volumes) opacityByName[vol.name] = vol.opacity;

    // Friendly name for a value row: a user layer shows its sidebar name (not
    // the raw "lesion-<timestamp>" id), an atlas its short name, the fixed
    // helpers their labels.
    const RETINO_SHORT = {
      mni152: "MNI152", wang2015_maxprob: "Wang",
      benson_polar_angle: "PolarAng", benson_eccentricity: "Eccen",
      benson_visual_areas: "VArea", wm_polar_angle: "WM PolarAng",
      wm_eccentricity: "WM Eccen",
    };
    const readoutName = (rawName, canonName) => {
      if (rawName === "base_custom") return "Base"; // a custom base image, not the template
      const ln = layerNamesRef.current[rawName] || layerNamesRef.current[canonName];
      if (ln) return ln;
      const atlas = resolveAtlas(canonName);
      if (atlas) return atlas.short || atlas.id;
      return RETINO_SHORT[canonName] || shortLayerName(canonName);
    };

    for (const v of values) {
      const name = canon(v.name);
      const k = Math.round(v.value);
      if (k > 0) {
        if (name === "wang2015_maxprob" && WANG_LABELS[k]) labels["Wang ROI"] = WANG_LABELS[k];
        else if (name === "benson_visual_areas" && VAREA_LABELS[k]) labels["Visual Area"] = VAREA_LABELS[k];
        else if (atlasNamesRef.current[name]) {
          const tbl = atlasNamesRef.current[name];
          if (tbl[k]) labels[shortAtlas(name, resolveAtlas)] = tbl[k];
        }
      }
      // Build a numeric value row only for volumes the user can actually see.
      // Hidden-label helpers (suffix "__labels") and opacity-0 helpers are
      // skipped; the base volume (opacity undefined here only if unset) stays.
      const opacity = opacityByName[v.name];
      const visible = layerShownRef.current[v.name] ?? (opacity === undefined || opacity > 0);
      // Left out: hidden label layers, and a quality fix's preview (lib/fixPreview.js).
      if (typeof v.value === "number" && visible && !String(name || "").endsWith("__labels")
          && !String(v.name || "").startsWith("__qc_fix")) {
        valueRows.push({ name: readoutName(v.name, name), value: v.value });
      }
    }
    // For each user layer with a chosen label atlas, look up the region
    // name from THAT atlas at the current voxel and surface it as
    // `LayerShort → AtlasShort` : "Region name" in the labels bar.
    const extra = {};
    for (const [layerId, atlasId] of Object.entries(layerLabelAtlas)) {
      if (!atlasId) continue;
      const v = values.find((x) => canon(x.name) === atlasId);
      if (!v) continue;
      const k = Math.round(v.value);
      if (k <= 0) continue;
      const tbl = atlasNamesRef.current[resolveAtlas(atlasId)?.id || atlasId];
      if (tbl?.[k]) {
        extra[`${readoutName(layerId, layerId)}↦${shortAtlas(atlasId, resolveAtlas)}`] = tbl[k];
      }
    }
    const mergedLabels = Object.keys(extra).length ? { ...labels, ...extra } : labels;

    // Debounce label and value updates (40ms) to prevent flicker when scrolling
    // rapidly between named and unnamed atlas regions. Position updates (mm/vox)
    // remain immediate so the coordinate display stays responsive.
    clearTimeout(labelsDebounceRef.current);
    labelsDebounceRef.current = setTimeout(() => {
      setCrosshairLabels(mergedLabels);
      setCrosshairValues(valueRows);
    }, 40);
  }, [layerLabelAtlas, resolveAtlas]);

  // ===== Retinotopy handlers =====
  const handleRetToggle = async (id) => {
    const cfg = ALL_RETINOTOPY_LAYERS.find((l) => l.id === id);
    const s = retState[id];
    const viewer = viewerRef.current;
    if (!cfg || !viewer) return;
    if (s.visible) {
      viewer.removeOverlayByName(id);
      if (cfg.labelLayerId) viewer.removeHiddenLabelLayer(cfg.labelLayerId);
      setRetState((p) => ({ ...p, [id]: { ...p[id], visible: false } }));
    } else {
      const vol = await viewer.addOverlayFromUrl({ ...cfg, opacity: s.opacity, colormap: s.colormap });
      if (vol) {
        if (cfg.labelLayerId && cfg.labelLayerUrl) {
          await viewer.addHiddenLabelLayer(cfg.labelLayerId, cfg.labelLayerUrl);
        }
        setRetState((p) => ({ ...p, [id]: { ...p[id], visible: true } }));
        refreshOverlayMeta(id);
        toast.success(`${cfg.name} loaded`);
      }
    }
  };
  const handleRetOpacity = (id, v) => {
    setRetState((p) => ({ ...p, [id]: { ...p[id], opacity: v } }));
    viewerRef.current?.setOverlayOpacity(id, v);
  };
  const handleRetColormap = (id, cm) => {
    setRetState((p) => ({ ...p, [id]: { ...p[id], colormap: cm } }));
    viewerRef.current?.setOverlayColormap(id, cm);
  };

  // ===== Standard atlases handlers =====
  // Label fetching + normalisation now lives in useAtlasRegions/lib/atlasLabels;
  // this file no longer knows what shape a label file has.

  const handleAtlasToggle = async (id) => {
    const cfg = resolveAtlas(id);
    const viewer = viewerRef.current;
    if (!cfg || !viewer) return;
    const s = atlasState[cfg.id] || { opacity: cfg.opacity, colormap: cfg.colormap };
    if (s.visible) {
      viewer.removeOverlayByName(cfg.id);
      setAtlasState((p) => ({ ...p, [cfg.id]: { ...p[cfg.id], visible: false } }));
    } else {
      const vol = await viewer.addOverlayFromUrl({ ...cfg, opacity: s.opacity, colormap: s.colormap });
      if (vol) {
        await ensureAtlasRegions(cfg);
        setAtlasState((p) => ({
          ...p,
          [cfg.id]: { ...(p[cfg.id] || { opacity: cfg.opacity, colormap: cfg.colormap }), visible: true },
        }));
        refreshOverlayMeta(cfg.id);
        toast.success(`${cfg.name} loaded`);
        // visfAtlas ROIs sit on higher visual cortex (ventral occipital-temporal
        // and lateral occipital). Default crosshair at brain centre never
        // intersects them — auto-jump so the user can immediately see colour.
        if (cfg.id === "visfatlas" && VISFATLAS_NAV_MM) {
          viewer.setCrosshairMM?.(...VISFATLAS_NAV_MM);
        }
      }
    }
  };
  const handleAtlasOpacity = (id, v) => {
    setAtlasState((p) => ({ ...p, [id]: { ...p[id], opacity: v } }));
    viewerRef.current?.setOverlayOpacity(id, v);
  };
  const handleAtlasColormap = (id, cm) => {
    setAtlasState((p) => ({ ...p, [id]: { ...p[id], colormap: cm } }));
    viewerRef.current?.setOverlayColormap(id, cm);
  };
  // Show only the chosen regions of an atlas. Implemented as a colormap-label
  // alpha mask rather than by editing voxels, so it is instant and reversible
  // and never touches the atlas on disk.
  const handleAtlasIsolate = (atlasId, values) => {
    const cfg = resolveAtlas(atlasId);
    if (!cfg) return;
    const set = values && values.length ? new Set(values) : null;
    setAtlasIsolate((p) => {
      const next = { ...p };
      if (set) next[cfg.id] = set;
      else delete next[cfg.id];
      return next;
    });
    viewerRef.current?.setOverlayLabelFilter?.(cfg.id, set ? [...set] : null);
  };

  // Persist per-region colours onto the atlas's own label file, so a colour
  // scheme travels with the atlas folder instead of living in app state.
  const handleAtlasRegionColors = async (atlasId, colors) => {
    const cfg = resolveAtlas(atlasId);
    if (!cfg) return;
    try {
      await patchAtlas(cfg.id, { colors });
      clearAtlasRegions(cfg.id);
      const fresh = await ensureAtlasRegions(cfg);
      viewerRef.current?.setOverlayLabelColors?.(cfg.id, fresh);
    } catch (e) {
      toast.error("Could not save that colour", { description: e?.message });
    }
  };

  // Clip an atlas out of the 3D clip-plane grouping (SMALL-PROBLEMS 18). The
  // per-overlay clip plumbing is generic by id, so this is the user-layer
  // handler applied to an atlas — no new logic.
  const handleAtlasClipChange = (id, clipOn) => handleUserClipChange(id, clipOn);

  // Jump the crosshair to an atlas region's center (label-list navigate button).
  const handleAtlasNavigate = async (atlasId, labelValue) => {
    const cfg = resolveAtlas(atlasId);
    if (!cfg) return;
    // Prefer the centroid the registry already computed at install time (it is
    // snapped onto an in-region voxel, so a bilateral single-label region lands
    // ON itself instead of on the midline). Falls back to the client-side scan
    // for an atlas whose labels predate that.
    const seeded = (atlasRegions[cfg.id] || []).find((r) => r.value === labelValue)?.centroidMM;
    const mm = seeded || viewerRef.current?.getAtlasRegionCentroidMM?.(cfg.id, labelValue);
    if (mm) viewerRef.current?.setCrosshairMM?.(...mm);
    else toast.info("That region has no voxels in the loaded atlas");
  };

  // Turn selected atlas regions into a mask layer (Region -> ROI).
  const handleAtlasRegionMask = async (atlasId, values, label) => {
    const cfg = resolveAtlas(atlasId);
    if (!cfg || !values?.length) return;
    try {
      const res = await regionMask(cfg.id, values, label);
      const r = await fetch(res.url);
      await ensureOk(r);
      const blob = await r.blob();
      const file = new File([blob], res.filename, { type: "application/gzip" });
      await addUserFile(file, "roi");
      toast.success(`${res.regions.length} region(s) added as an ROI layer`);
    } catch (e) {
      toast.error("Could not build that region mask", { description: e?.message });
    }
  };

  // ===== Generic user-uploaded layer add (volume) =====
  const addUserFile = async (file, type, opts = {}) => {
    const viewer = viewerRef.current;
    if (!viewer) return null;
    // A .mif is turned into a NIfTI first, so the analyses can read it too.
    try { file = await niftiFileFor(file); } catch (e) {
      toast.error("Could not read this MRtrix image", { description: `${file?.name}: ${e?.message || e}` });
      return null;
    }
    const id = `${type}-${Date.now()}`;
    // Palette cycling (item 96) — cmapCursor is a ref incremented synchronously
    // here (not derived from userLayers.length) so a multi-file upload loop
    // (item 95) gives each file in the SAME batch a different colormap; see the
    // cmapCursor declaration above for why state-derived counting breaks that.
    const nextCmap = (palette, key) => {
      const idx = cmapCursor.current[key] % palette.length;
      cmapCursor.current[key] += 1;
      return palette[idx];
    };
    const cm =
      opts.colormap ||
      (type === "lesion" ? nextCmap(LESION_CMAP_PALETTE, "lesion")
        : type === "activation" ? nextCmap(ACTIVATION_CMAP_PALETTE, "activation")
        : type === "atlas" ? "random"
        : nextCmap(ROI_CMAP_PALETTE, "roi"));
    const opacity = opts.opacity ?? (type === "lesion" ? 0.85 : 0.8);
    const vol = await viewer.addOverlayFromFile(file, {
      colormap: cm, opacity, name: id,
      // Drives the per-type defaults in the viewer: the activation threshold
      // defaults (49) and the initial "mask zero voxels" toggle state — on for
      // lesion/ROI masks so their zero background can't veil the base scan (45),
      // off for activation maps so zeros follow the threshold logic (48).
      overlayKind: type,
    });
    if (!vol) return null;
    // `loaded` + `diskPath`: the File as loaded and where it is on disk, so a
    // workspace saved with links can point to it — only while the layer still
    // IS that file (an in-app edit replaces it and must be embedded instead).
    const diskPath = opts.fullPath || window.mrlatte?.getPathForFile?.(file) || null;
    userFileCache.current[id] = { file, colormap: cm, loaded: file, diskPath };
    // A layer the user adds blooms in and its card glows once; one Undo puts
    // back glows without the bloom; opening a workspace does neither.
    if (!opts.noEffect) {
      markFresh(id);
      if (!opts.quiet) viewer.fxBloom?.();
    }
    // Layers are named by their file: the section they sit in says what they
    // are (lists that mix kinds add a "(lesion)" suffix themselves).
    const layerName = file.name;
    setUserLayers((p) => [
      ...p,
      { id, name: opts.name || layerName, type, visible: true, opacity, colormap: cm,
        clip: type !== "lesion" && type !== "activation",
        description: `${(file.size / 1024).toFixed(1)} KB`,
        // Desktop-only (Electron's webUtils.getPathForFile via preload) — a
        // plain browser <input type=file> cannot expose a real filesystem
        // path, so this stays null there and the hover tooltip falls back
        // to the layer name.
        fullPath: diskPath },
    ]);
    refreshOverlayMeta(id);
    // opts.quiet: an undo putting many layers back shouldn't toast each one.
    if (!opts.quiet) toast.success(`${typeLabel(type)} loaded`, { description: file.name });
    // Anything new invalidates the app undo stack: restoring an older snapshot
    // would silently drop this layer. (An undo's own quiet adds don't count.)
    if (!opts.quiet) setUndoStack([]);
    return id; // the new layer id, so callers (workspace restore) can post-configure it
  };

  // "Save" Lesion Network Map → Activation Maps (item 59) — thin wrapper over
  // addUserFile so the network map gets full threshold/colormap controls
  // instead of the panel's own ad-hoc overlay.
  const handleSaveLnmActivation = (file, name) => addUserFile(file, "activation", { name });

  const handleUserToggle = (id) => {
    const layer = userLayers.find((l) => l.id === id);
    const viewer = viewerRef.current;
    if (!layer || !viewer) return;
    if (layer.visible) {
      // Zero the opacity rather than removing the volume. This preserves all
      // runtime state on the NiiVue NVImage object: __maskZero,
      // __origColormap, __userThreshold, __invertThreshold, and the derived
      // __thr_* LUT registration. Removing and re-adding (the old approach)
      // created a fresh NVImage and silently wiped mask-zero and threshold
      // state. The volume is only truly removed on explicit user "remove" via
      // handleUserRemove.
      viewer.setOverlayOpacity(id, 0);
      setUserLayers((p) => p.map((l) => (l.id === id ? { ...l, visible: false } : l)));
    } else {
      // Restore the saved opacity. No refreshOverlayMeta needed — vol state was
      // never destroyed so overlayMeta is already up to date.
      viewer.setOverlayOpacity(id, layer.opacity);
      setUserLayers((p) => p.map((l) => (l.id === id ? { ...l, visible: true } : l)));
    }
  };
  const handleUserOpacity = (id, v) => {
    setUserLayers((p) => p.map((l) => (l.id === id ? { ...l, opacity: v } : l)));
    viewerRef.current?.setOverlayOpacity(id, v);
  };
  const handleUserColormap = (id, cm) => {
    setUserLayers((p) => p.map((l) => (l.id === id ? { ...l, colormap: cm } : l)));
    viewerRef.current?.setOverlayColormap(id, cm);
  };
  // Colormap-direction invert (item 55) — mirrors handleUserColormap. Only
  // wired to activation-map layers (see UserLayerList below); the viewer
  // method is a no-op for base volume / categorical atlases regardless.
  const handleUserColormapInvert = (id, on) => {
    viewerRef.current?.setColormapInverted?.(id, on);
    setOverlayMeta((p) => ({
      ...p,
      [id]: { ...(p[id] || {}), colormapInverted: on },
    }));
  };
  const handleUserClipChange = (id, clipOn) => {
    viewerRef.current?.setOverlayClip?.(id, clipOn);
    setOverlayMeta((p) => ({
      ...p,
      [id]: { ...(p[id] || {}), clip: clipOn },
    }));
  };
  // Manual move / rotate / scale of a lesion mask or activation map
  // (lib/overlayTransform.js). The viewer shows the new position at once; the
  // layer's cached FILE is then replaced by a copy whose header carries the very
  // same affine. Every consumer of userFileCache — the analyses that POST the
  // file, Download, Duplicate, Edit, workspace save — therefore works on what is
  // on screen without knowing an adjustment exists. `original` keeps the file as
  // loaded so the adjustment stays editable and Reset is exact.
  // If the file can't take a new header (not NIfTI-1), the overlay is put back:
  // showing a position the analyses would silently ignore is the one outcome
  // this must never produce.
  const transformSeq = useRef({});
  // `opts.live` = a slider is being dragged: show it, but leave the file alone
  // until the drag ends (the commit that follows rewrites it once, instead of
  // re-gzipping a volume on every pixel of mouse travel).
  const handleUserTransform = async (id, t, opts) => {
    const viewer = viewerRef.current;
    const cached = userFileCache.current[id];
    if (!viewer || !cached?.file) return;
    const next = normalizeTransform(t);
    const identity = isIdentityTransform(next);
    const affine = viewer.setOverlayTransform?.(id, next);
    if (!affine) return;
    // An unmoved transform is dropped, unless it carries a chosen turn pivot.
    setUserLayers((p) => p.map((l) => (l.id === id ? { ...l, transform: identity && !next.pivot ? undefined : next } : l)));
    const original = cached.original || cached.file;
    const seq = (transformSeq.current[id] = (transformSeq.current[id] || 0) + 1);
    if (opts?.live) return;
    const current = () => transformSeq.current[id] === seq && userFileCache.current[id] === cached;
    try {
      const file = identity ? original : await fileWithAffine(original, affine);
      if (!current()) return;          // a newer adjustment, or the layer was removed
      cached.file = file;
      if (identity) delete cached.original;
      else cached.original = original;
    } catch (e) {
      if (!current()) return;
      viewer.setOverlayTransform?.(id, null);
      cached.file = original;
      delete cached.original;
      setUserLayers((p) => p.map((l) => (l.id === id ? { ...l, transform: undefined } : l)));
      toast.error("This overlay can't be adjusted", {
        description: "Its file format can't store a new position, so it was put back where it was.",
      });
    }
  };
  // Removes a layer with no snapshot and no toast — for callers where it isn't
  // going away from the user's point of view (Edit moves it into the drawing,
  // "Use as base instead" turns it into the base).
  const removeUserLayerNow = (id) => {
    viewerRef.current?.removeOverlayByName(id);
    delete userFileCache.current[id];
    setUserLayers((p) => p.filter((l) => l.id !== id));
    setOverlayMeta((p) => {
      const n = { ...p };
      delete n[id];
      return n;
    });
  };
  // The user's Remove: snapshotted first (a drawn mask exists only in memory),
  // so the toast's Undo and Edit > Undo can bring it back (offerUndo, below).
  const handleUserRemove = async (id) => {
    const layer = userLayers.find((l) => l.id === id);
    let snapshot = null;
    try { if (layer) snapshot = await getWorkspaceSnapshot("memory"); } catch (_e) { /* removed without an undo */ }
    removeUserLayerNow(id);
    if (layer) offerUndo(`Removed ${layer.name}`, snapshot);
  };

  // Explicit per-object download of a saved/loaded mask (item 39: download is
  // separate from save). Uses the cached File; no re-encode.
  const handleUserDownload = async (id) => {
    const cached = userFileCache.current[id];
    if (!cached?.file) { toast.error("No downloadable file for this layer"); return; }
    try {
      const buf = new Uint8Array(await cached.file.arrayBuffer());
      await saveBinaryFile(cached.file.name || `${id}.nii.gz`, cached.file.type || "application/gzip", buf);
    } catch (e) {
      toast.error("Download failed", { description: e?.message });
    }
  };

  // Re-open a saved/loaded mask in the editable drawing (item 39: saved objects
  // are re-editable). Loads its file into nv.drawBitmap via the item-37 path.
  const handleUserEdit = async (id) => {
    const cached = userFileCache.current[id];
    if (!cached?.file) { toast.error("No editable file for this layer"); return; }
    const layer = userLayers.find((l) => l.id === id);
    viewerRef.current?.drawClear?.();
    const ok = await viewerRef.current?.loadDrawingFromVolume?.(cached.file);
    if (!ok) return;
    editingStyleRef.current = captureLayerStyle(layer, overlayMeta[id]);
    // Fully unload the source layer rather than just hiding it (item 5): Save
    // always creates a NEW layer, so leaving the original around — even
    // invisible — meant editing then saving left both the old and new file.
    removeUserLayerNow(id);
    // Prefill the save-name box with the original name so pressing Save again
    // reuses it by default (still editable) instead of minting a new name.
    setEditingSaveName(layer?.name || "");
    setEditNonce((n) => n + 1);
    // Collapse Load-Mask, expand Draw, and make sure paint mode is on. Opening
    // the Draw section mounts DrawingPanel, which mirrors the viewer's paint
    // state on subscribe (setDrawingActiveCallback) → shows "Drawing · Active".
    setLesionSectionOpen(false);
    setDrawingSectionOpen(true);
    viewerRef.current?.setDrawingEnabled?.(true);
    toast.success("Loaded into Draw mask — edit it there");
  };

  // Clone a saved mask as a brand-new layer, named "Copy of {original}" (item
  // 5). Reuses the cached File — no re-draw, no touching the original.
  const handleUserDuplicate = async (id) => {
    const cached = userFileCache.current[id];
    if (!cached?.file) { toast.error("No duplicable file for this layer"); return; }
    const layer = userLayers.find((l) => l.id === id);
    await addUserFile(cached.file, layer?.type || "lesion", { name: `Copy of ${layer?.name || id}` });
  };

  // ===== Overlay threshold / mask-zero handling =====
  // Pulls the volume's data range from niivue after a load so the
  // dual-threshold slider knows globalMin / globalMax. Called for every
  // overlay we add (retinotopy, standard atlas, user upload, custom atlas).
  const refreshOverlayMeta = useCallback((id) => {
    // Wait a tick for niivue to compute global_min/max after volume load.
    setTimeout(() => {
      const info = viewerRef.current?.getOverlayInfo(id);
      // Merge rather than replace: optimistic flags set by handleIgnoreZeroChange
      // and handleInvertThresholdChange must survive the async refresh, and
      // getOverlayInfo now correctly returns those flags anyway.
      if (info) setOverlayMeta((p) => ({ ...p, [id]: { ...(p[id] || {}), ...info } }));
    }, 60);
  }, []);

  const handleCalRangeChange = (id, cal_min, cal_max) => {
    viewerRef.current?.setOverlayCalRange(id, cal_min, cal_max);
    setOverlayMeta((p) => ({
      ...p,
      [id]: { ...(p[id] || {}), cal_min, cal_max },
    }));
    scheduleThresholdVolume(id, cal_min, cal_max, overlayMeta[id]?.invertThreshold);
    // Colour range locked to the visibility values: it follows them.
    if (overlayMeta[id]?.colorLocked) handleColorRangeChange(id, ...lockedColorRange(overlayMeta[id], cal_min, cal_max));
  };
  // "lock" beside a layer's colour range (ColorLockContext → LayerControlAdvanced).
  // Turning it on snaps the colour range to the current visibility values.
  const handleColorLockChange = (id, on) => {
    setOverlayMeta((p) => ({ ...p, [id]: { ...(p[id] || {}), colorLocked: !!on } }));
    const m = overlayMeta[id];
    if (on && m && Number.isFinite(m.cal_min) && Number.isFinite(m.cal_max)) handleColorRangeChange(id, ...lockedColorRange(m, m.cal_min, m.cal_max));
  };
  // mrview-style colour-scaling range, independent of the visibility window.
  const handleColorRangeChange = (id, color_min, color_max) => {
    viewerRef.current?.setOverlayColorRange(id, color_min, color_max);
    setOverlayMeta((p) => ({
      ...p,
      [id]: { ...(p[id] || {}), color_min, color_max },
    }));
  };
  // One-click auto-contrast: snap an overlay's colour range to its robust
  // 2–98th-percentile intensity window.
  const handleAutoColorRange = (id) => {
    const v = viewerRef.current?.getVolume?.(id);
    const r = robustRange(v);
    if (!r) return toast.error("Auto-contrast unavailable for this layer");
    handleColorRangeChange(id, r[0], r[1]);
  };
  // Same idea as handleAutoColorRange, but for the VISIBILITY threshold
  // instead of the colour-scaling range — snaps to the robust 2-98th
  // percentile window so background/outlier voxels drop out of view.
  const handleAutoThreshold = (id) => {
    const v = viewerRef.current?.getVolume?.(id);
    const r = robustRange(v);
    if (!r) return toast.error("Auto-threshold unavailable for this layer");
    handleCalRangeChange(id, r[0], r[1]);
  };
  // Base-volume window presets.
  const handleBaseAutoWindow = () => {
    const v = viewerRef.current?.getBaseVolume?.();
    const r = robustRange(v);
    if (!r) return toast.error("Auto-contrast unavailable");
    handleBaseCalRange(null, r[0], r[1]);
  };
  const handleBaseFullWindow = () => {
    const range = viewerRef.current?.getBaseRange?.();
    if (!range) return;
    handleBaseCalRange(null, range.global_min, range.global_max);
  };
  const handleIgnoreZeroChange = (id, on) => {
    viewerRef.current?.setIgnoreZeroVoxels(id, on);
    setOverlayMeta((p) => ({
      ...p,
      [id]: { ...(p[id] || {}), ignoreZeroVoxels: on },
    }));
    // No refreshOverlayMeta: mask-zero no longer mutates cal_min/cal_max,
    // so the async re-read has nothing to sync and would only introduce jitter.
  };
  const handleInvertThresholdChange = (id, on) => {
    viewerRef.current?.setOverlayInvertThreshold(id, on);
    setOverlayMeta((p) => ({
      ...p,
      [id]: { ...(p[id] || {}), invertThreshold: on },
    }));
    // getOverlayInfo returns vol.__userThreshold values, which are stable
    // across invert toggles (the threshold range itself doesn't change —
    // only the alpha mask direction does). No refresh needed in either
    // direction.
    scheduleThresholdVolume(id, overlayMeta[id]?.cal_min, overlayMeta[id]?.cal_max, on);
    const m = overlayMeta[id];
    if (m?.colorLocked) handleColorRangeChange(id, ...lockedColorRange({ ...m, invertThreshold: on }, m.cal_min, m.cal_max));
  };

  const handleEccenInvert = useCallback(() => {
    setEccenInverted((prev) => {
      const next = !prev;
      viewerRef.current?.setColormapInverted?.("benson_eccentricity", next);
      return next;
    });
  }, []);

  // Ensure a standard atlas is loaded as a queryable niivue volume + its
  // labels are fetched. If not already present, loads it invisibly
  // (opacity 0) so it can be sampled without visually clashing. Returns the
  // atlas NVImage, or null. Shared by the label-atlas picker and the lesion
  // report.
  const ensureAtlasLoaded = useCallback(async (atlasId, { silent = false } = {}) => {
    if (!atlasId) return null;
    const viewer = viewerRef.current;
    const nv = viewer?.getNiivue();
    if (!viewer || !nv) return null;
    const cfg = resolveAtlas(atlasId);
    if (!cfg) return null;
    const existing = nv.volumes?.find((v) => v?.name === cfg.id);
    if (existing) {
      await ensureAtlasRegions(cfg);
      return existing;
    }
    const vol = await viewer.addOverlayFromUrl({ ...cfg, opacity: 0 });
    if (vol) {
      await ensureAtlasRegions(cfg);
      setAtlasState((p) => ({
        ...p,
        [cfg.id]: { ...(p[cfg.id] || { colormap: cfg.colormap }), visible: false, opacity: 0 },
      }));
      if (!silent) toast.success(`${cfg.short} loaded for label lookup`);
    }
    return vol;
  }, [resolveAtlas, ensureAtlasRegions]);

  // Retinotopy layers whose speculative preload already failed — see the guard
  // in ensureRetinotopyLoaded below. A ref, not state: nothing renders from it.
  const failedRetinotopyRef = useRef(new Set());

  // CPU-only copies of the retinotopy maps, for the lesion-aware overlap
  // legend. They are decoded with niivue's own loader (so `img`, `dims`,
  // `dimsRAS`, `matRAS` are exactly what a loaded layer has) but never added
  // to the viewer: four hidden full-resolution float maps used to be uploaded
  // to the GPU at opacity 0 as soon as any lesion existed, and every later
  // layer change re-processed them too — a multi-second stall right after
  // drawing. A map the user turns ON still goes into the viewer as before
  // (handleRetToggle); retinoVolume() prefers that copy when there is one.
  const retinoDataRef = useRef(new Map());     // id -> NVImage (not in niivue)
  const retinoLoadingRef = useRef(new Map());  // id -> in-flight load promise
  const retinoVolume = useCallback(
    (id) => viewerRef.current?.getVolume?.(id) || retinoDataRef.current.get(id) || null,
    []
  );

  // Make a retinotopy map available to the overlap legend (CPU only, see above).
  const ensureRetinotopyLoaded = useCallback(async (layerId, { silent = false } = {}) => {
    if (!layerId) return null;
    const cfg = ALL_RETINOTOPY_LAYERS.find((l) => l.id === layerId);
    if (!cfg) return null;
    const existing = retinoVolume(layerId);
    if (existing?.img) return existing;
    // A speculative preload that already failed is not going to start working:
    // the WM maps ship with an optional module, so on a core install they 404
    // every time. The preload effect re-fires whenever a lesion appears or
    // disappears — and the scratch drawing makes that happen constantly — so
    // without this the app re-requests a known-absent file on every edit.
    // Only speculative loads are remembered; an explicit user-initiated load
    // still retries (the module may have been installed since).
    if (silent && failedRetinotopyRef.current.has(layerId)) return null;
    if (retinoLoadingRef.current.has(layerId)) return retinoLoadingRef.current.get(layerId);
    const load = (async () => {
      let vol = null;
      try {
        vol = await NVImage.loadFromUrl({ url: cfg.url, name: layerId });
      } catch (_e) {
        vol = null;
      }
      if (vol?.img) {
        retinoDataRef.current.set(layerId, vol);
        failedRetinotopyRef.current.delete(layerId);
        setRetAtlasTick((t) => t + 1);
        // `silent` covers failure as well as success: toasting about an
        // optional module the user never asked for is noise.
        if (!silent) toast.success(`${cfg.name} loaded for overlap lookup`);
        return vol;
      }
      if (silent) failedRetinotopyRef.current.add(layerId);
      else toast.error(`Couldn't load ${cfg.name}`, { description: "Check it's still installed (Atlases → Manage), then try again." });
      return null;
    })();
    retinoLoadingRef.current.set(layerId, load);
    try {
      return await load;
    } finally {
      retinoLoadingRef.current.delete(layerId);
    }
  }, [retinoVolume]);

  // Set a label-atlas for an activation layer. Auto-loads the chosen atlas
  // (invisible) if needed so the niivue volume is queryable at the crosshair.
  const handleLayerLabelAtlasChange = async (layerId, atlasId) => {
    setLayerLabelAtlas((p) => ({ ...p, [layerId]: atlasId || null }));
    if (!atlasId) return;
    await ensureAtlasLoaded(atlasId);
  };

  // Base-volume handlers (hooks/useBaseVolume.js) + tract/mesh handlers
  // (hooks/useTracts.js). Same local names as before extraction.
  const {
    handleBaseUpload, baseLoading, markBaseLoadedExternally, handleDicomImport, loadDicomSeries, handleResetBase, baseDicom,
    handleBaseVisibilityToggle, handleBaseOpacity, handleBaseColormap,
    handleBaseCalRange, handleBaseColorbarToggle, refreshBaseOverlayMeta,
    baseTransform, handleBaseTransform,
  } = useBaseVolume({
    viewerRef, baseVisible, setBaseLabel, setBaseVisible, setBaseOpacity,
    setBaseColormap, setBaseColorbarOn, setBaseOverlayMeta, setDicomJob,
    setDicomProgress, setDicomDownload, setLoadedSeriesId, setBaseFullPath,
  });
  const {
    handleTractUpload, cancelTractLoad, handleTractColorMode, handleTractSolidColor, handleTractOpacity,
    handleTractRemove, buildTractReportModelFor, handleSaveTract,
    handleTractRenderChange, handleTractVisible, handleTractClip,
  } = useTracts({
    viewerRef, tractLayers, setTractLayers, setTractLoading,
    setTractLoadError, tractDirectionMap, tractRender, setTractRender,
  });

  // ===== 4D frame stepper =====
  // Re-seed whenever the base volume changes (new upload, reset, or a quick-
  // open route) rather than touching useBaseVolume.js itself — a 3D base
  // resets nFrames back to 1, which is what keeps the stepper hidden again.
  useEffect(() => {
    const info = viewerRef.current?.getFrameInfo?.();
    if (info) setFrameInfo(info);
    setBaseOnMniGrid(baseIsMniTemplateGrid(viewerRef.current));
  }, [baseLabel]);
  const handleFrameChange = useCallback((frame, nFrames) => {
    setFrameInfo({ frame, nFrames });
  }, []);
  const stepFrame = useCallback((dir) => {
    const frame = viewerRef.current?.stepFrame?.(dir);
    if (typeof frame === "number") setFrameInfo((p) => ({ ...p, frame }));
  }, []);
  const setFrame = useCallback((i) => {
    const frame = viewerRef.current?.setFrame?.(i);
    if (typeof frame === "number") setFrameInfo((p) => ({ ...p, frame }));
  }, []);

  // Simulated base-volume loading progress bar. niivue's loader exposes no
  // byte/percent progress hook (checked — nothing like onProgress in its
  // source), so this can't be a real percentage; it climbs toward 90% over a
  // plausible duration and snaps to 100% on actual completion, same pattern
  // SplashScreen already uses for the app's own boot progress.
  const [loadBarPct, setLoadBarPct] = useState(0);
  const [loadBarVisible, setLoadBarVisible] = useState(false);
  const wasBaseLoadingRef = useRef(false);
  useEffect(() => {
    if (baseLoading) {
      wasBaseLoadingRef.current = true;
      setLoadBarVisible(true);
      setLoadBarPct(0);
      const start = Date.now();
      const CLIMB_MS = 5000;
      let raf;
      const tick = () => {
        const pct = Math.min(90, ((Date.now() - start) / CLIMB_MS) * 90);
        setLoadBarPct(pct);
        if (pct < 90) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(raf);
    }
    if (wasBaseLoadingRef.current) {
      wasBaseLoadingRef.current = false;
      setLoadBarPct(100);
      const t = setTimeout(() => setLoadBarVisible(false), 220);
      return () => clearTimeout(t);
    }
  }, [baseLoading]);

  // Timeseries graph data: intensity at the crosshair voxel across every
  // frame. Depends on crosshairVox (recompute on crosshair move) and
  // baseLabel (force a recompute on a NEW 4D volume even if the crosshair
  // numerically didn't move) — not on frameInfo.frame, since the series
  // itself doesn't change as you step through it, only which frame is marked.
  const [timeseriesData, setTimeseriesData] = useState(null);
  useEffect(() => {
    if (!(frameInfo.nFrames > 1) || !crosshairVox) { setTimeseriesData(null); return; }
    const [vx, vy, vz] = crosshairVox;
    const values = viewerRef.current?.getTimeseriesAtVoxel?.(Math.round(vx), Math.round(vy), Math.round(vz));
    setTimeseriesData(values || null);
  }, [crosshairVox, frameInfo.nFrames, baseLabel]);

  // Explorer double-click / file-association quick-open (no-op in the
  // browser build, and for any window not opened with a file). Resolves
  // initialBaseVolume BEFORE the viewer ever mounts, so a base/timeseries
  // quick-open loads straight from the double-clicked file — no MNI152
  // fetch-then-swap flash.
  // applyWorkspace is declared further down; the quick-open hook reaches it
  // through this ref (assigned right after its declaration).
  const applyWorkspaceRef = useRef(null);
  const { initialBaseVolume, openDroppedFiles, launchedPlain } = useQuickOpenFile({
    applyWorkspace: (ws) => applyWorkspaceRef.current?.(ws),
    rememberBaseFile: (file) => viewerRef.current?.rememberBaseFile?.(file),
    viewerReady, handleBaseUpload, markBaseLoadedExternally, addUserFile, removeUserLayer: removeUserLayerNow,
    setAsymmetric, setSliceType, setFocusMode,
  });
  // The home screen is up: a plain start, not dismissed, viewer ready.
  const homeShowing = launchedPlain && !homeDismissed && viewerReady;
  // Ctrl+K pressed there doesn't open the palette later, once the page goes.
  useEffect(() => { if (homeShowing && showPalette) setShowPalette(false); }, [homeShowing, showPalette]);

  // The viewer's starting base, decided once: a quick-opened file, else the
  // template, or nothing (NO_BASE) when the template module was removed. It
  // waits for /api/modules so a template that is not there is never fetched
  // (the backend answers a missing file with index.html, which niivue rejects).
  const [startBase, setStartBase] = useState(null);
  const [noTemplateMinimised, setNoTemplateMinimised] = useState(false);
  useEffect(() => {
    if (startBase || !initialBaseVolume) return;
    if (initialBaseVolume !== BASE_VOLUME) {
      setStartBase(initialBaseVolume);
    } else if (!modulesLoading) {
      setStartBase(templateMissing ? NO_BASE : BASE_VOLUME);
      if (templateMissing) setBaseLabel(NO_BASE.name);
    }
  }, [startBase, initialBaseVolume, modulesLoading, templateMissing]);

  // The template reinstalled (Atlas Manager) while nothing is shown: load it.
  // Once per time it comes back, so a failed load can't retry in a loop.
  // And the other way: removed (Atlas Manager) while it is the base — blank it
  // at once, overlays kept, rather than leave it on screen until a restart.
  const autoTemplateRef = useRef(false);
  useEffect(() => {
    if (templateMissing) {
      autoTemplateRef.current = false;
      if (viewerReady && baseLabel === BASE_VOLUME.name && viewerRef.current?.blankBase?.()) {
        setBaseLabel(NO_BASE.name);
      }
      return;
    }
    if (!viewerReady || baseLabel !== NO_BASE.name || modulesOk !== true || autoTemplateRef.current) return;
    autoTemplateRef.current = true;
    handleResetBase();
  }, [templateMissing, viewerReady, baseLabel, modulesOk, handleResetBase]);

  // ===== Inflated brain support removed per user request =====

  // ===== Clear all overlays =====
  const clearAllOverlays = async () => {
    await viewerRef.current?.clearAllOverlays();
    setRetState(initRetState);
    setAtlasState(initAtlasState);
    setUserLayers([]);
    setTractLayers([]);
    setOverlayMeta({});
    userFileCache.current = {};
    tractDirectionMap.current = {};
    clearAtlasRegions();
    cmapCursor.current = { lesion: 0, activation: 0, roi: 0 };
    setCrosshairLabels({});
    setCrosshairValues([]);
    publishCrosshairValues({});
    setSelectedLesionIds(new Set());
    setLayerLabelAtlas({});
    setLesionPickerOpen(false);
    setMeasurements([]);
    setLandmark(null);
    editingStyleRef.current = null;
    setInspected([]); // their layers are gone; don't leave empty cards in the panel
    setClearNonce((n) => n + 1);
    // No toast here: applyWorkspace calls this too. The user-facing Clear all
    // (confirmClearAll) says what happened, with its Undo.
  };

  // ===== Workspace save / restore =====
  // Standard atlases & retinotopy reload from static URLs (store settings
  // only). User volumes are embedded as base64 so the workspace is
  // self-contained. Per-layer cal-range fine-tuning restore for user
  // uploads is deferred to v2 (colormap/opacity are restored).
  // mode "link": each scan is saved as where it is on disk (path + size), so
  // the file is small; "embed": a copy of every scan goes inside. Anything
  // with no file on disk (the unsaved drawing, a layer made in the app) is
  // embedded either way. A DICOM base is linked to its source folder or zip
  // and converted again on open.
  // mode "memory": the File objects themselves, not base64 — an in-session undo
  // snapshot (see offerUndo), never written out, so no encoding cost or copy.
  const getWorkspaceSnapshot = useCallback(async (mode = "embed") => {
    const link = mode === "link";
    const memory = mode === "memory";
    const files = {};
    for (const l of userLayers) {
      const cached = userFileCache.current[l.id];
      if (cached?.file) {
        try {
          // A manually adjusted layer is saved as its ORIGINAL file plus the
          // adjustment (userLayers[].transform below), so it reopens still
          // adjustable and resettable rather than with the move baked in.
          const src = cached.original || cached.file;
          files[l.id] = link && cached.diskPath && src === cached.loaded
            ? { name: src.name, path: cached.diskPath, size: src.size }
            : memory ? { name: src.name, file: src }
            : { name: src.name, b64: await fileToBase64(src) };
        } catch (_e) { /* skip unreadable file */ }
      }
    }
    // The base volume itself (v6): a custom base is saved like a user layer
    // (linked or embedded); on the template there is nothing to save —
    // `label` says it was the template.
    const viewer = viewerRef.current;
    let base = null;
    const baseFile = viewer?.getBaseFile?.();
    if (baseLabel !== BASE_VOLUME.name) {
      if (link && baseDicom?.path) base = { name: baseLabel, dicom: baseDicom };
      else if (link && baseFullPath && baseFile) base = { name: baseFile.name, path: baseFullPath, size: baseFile.size };
      else if (baseFile) {
        try { base = memory ? { name: baseFile.name, file: baseFile } : { name: baseFile.name, b64: await fileToBase64(baseFile) }; } catch (_e) { base = null; }
      }
    }
    // The unsaved drawing, as the same .nii.gz Save would write.
    let drawing = null;
    if (viewer && viewer.isDrawingEmpty?.() === false) {
      try {
        const bytes = await viewer.getDrawingBytes?.();
        if (bytes) {
          const file = new File([bytes], "drawing.nii.gz");
          drawing = memory ? { file } : { b64: await fileToBase64(file) };
        }
      } catch (_e) { drawing = null; }
    }
    const adjusted = userLayers.some((l) => l.transform && !isIdentityTransform(l.transform));
    const baseAdjusted = !!(baseTransform && !isIdentityTransform(baseTransform));
    return {
      ...(memory && { memory }),   // marks an undo snapshot for applyWorkspace
      base,
      drawing,
      notes: layerNotes,
      mniLibrary: getMniLibrary(),
      mosaic: { axis: mosaicAxis, count: mosaicCount, rows: mosaicRows, gap: mosaicGap },
      // v5 = a layer carries a manual adjustment. Only stamped when one does:
      // an older MRLatte ignores the unknown field and would show (and analyse)
      // the overlay at its unadjusted position without a word, so it must
      // refuse such a file. Files with no adjustment stay v4 and keep opening
      // everywhere.
      // v6: a base, or any file saved as a link — older versions would drop those silently.
      // v7: the base moved by hand (view.baseTransform).
      version: baseAdjusted ? 7 : base || Object.values(files).some((f) => f.path) ? 6 : adjusted ? 5 : 4,
      savedAt: new Date().toISOString(),
      label: baseLabel,
      view: {
        sliceType, crosshair, crosshairWidth, crosshairColor, clipEnabled, clipDepth, clipAz, clipEl, asymmetric, largeSlice,
        baseVisible, baseOpacity, baseColormap, baseColormapInvert, baseColorbarOn,
        // Base intensity window + view chrome (v3).
        baseCalMin: baseOverlayMeta.cal_min, baseCalMax: baseOverlayMeta.cal_max,
        // The base's hand adjustment (move / turn / size), applied to the
        // base file as saved; absent when it wasn't moved.
        ...(baseTransform && { baseTransform }),
        sidebarCollapsed, topbarCollapsed, dragMode, radiological, sagittalNoseLeft, whiteBackground, orientationLabels, theme,
        activeOrientation,
        // Global tract
        // render settings (geometry, lighting, thickness, slab, display
        // fraction). Tract *layers* themselves stay unpersisted — only this
        // render-state object is saved, same as clipEnabled above.
        tractRender,
      },
      crosshairMM,
      retState,
      atlasState,
      layerLabelAtlas,
      userLayers: userLayers.map((l) => {
        const m = overlayMeta[l.id] || {};
        return {
          id: l.id, name: l.name, type: l.type, visible: l.visible,
          opacity: l.opacity, colormap: l.colormap,
          // Per-layer threshold (visibility) + colour-scaling ranges (v3).
          calMin: m.cal_min, calMax: m.cal_max,
          colorMin: m.color_min, colorMax: m.color_max, colorLocked: !!m.colorLocked,
          transform: l.transform,
        };
      }),
      measurements,
      landmark,
      pins,
      files,
    };
  }, [userLayers, overlayMeta, sliceType, crosshair, crosshairWidth, crosshairColor, clipEnabled, clipDepth, clipAz, clipEl,
      asymmetric, largeSlice, baseVisible, baseOpacity, baseColormap, baseColormapInvert, baseColorbarOn, baseOverlayMeta,
      sidebarCollapsed, topbarCollapsed, dragMode, radiological, sagittalNoseLeft, whiteBackground, orientationLabels, theme, activeOrientation,
      measurements, landmark, pins, crosshairMM, retState, atlasState, layerLabelAtlas, baseLabel, tractRender,
      layerNotes, mosaicAxis, mosaicCount, mosaicRows, mosaicGap, baseFullPath, baseDicom, baseTransform]);

  // A DICOM base saved as a link: convert its source again — the workspace
  // keeps where the scans are, not the converted volume. Says why it's slow.
  const restoreDicomBase = async (d, moved) => {
    const t = toast.loading("Converting the DICOM base again…", {
      description: `This workspace stores where the scans are (${d.path}), not the converted volume, so they are converted again. This can take a minute.`,
    });
    try {
      let files = null;
      if (d.type === "zip") {
        const r = await window.mrlatte?.readOpenFile?.(d.path);
        if (r?.ok) files = [new File([r.bytes], r.name || "dicom.zip")];
      } else {
        const r = await window.mrlatte?.readDicomFolder?.(d.path);
        if (r?.ok) files = r.files.map((f) => new File([f.bytes], f.name));
      }
      if (!files?.length) { moved.push(d.path); return; }
      await handleDicomImport(files, { source: { type: d.type, path: d.path }, seriesId: d.seriesId });
    } finally {
      toast.dismiss(t);
    }
  };

  const applyWorkspace = useCallback(async (ws) => {
    if (!ws || ![1, 2, 3, 4, 5, 6, 7].includes(ws.version)) {
      toast.error("Unsupported workspace file", {
        description: ws?.version > 7 ? "It was saved by a newer MRLatte — update to open it." : undefined,
      });
      return;
    }
    await clearAllOverlays();
    // A workspace saved with links names files on disk rather than carrying
    // them. The desktop app lets this window read exactly those (asking first
    // about any on another computer); each is then read where it was saved.
    // Missing ones are skipped and listed at the end ("files have moved").
    const linked = Object.values(ws.files || {}).some((f) => f?.path && !f.b64)
      || !!(ws.base && !ws.base.b64 && (ws.base.path || ws.base.dicom));
    const moved = [];
    const changed = [];
    if (linked) {
      if (window.mrlatte?.allowWorkspaceLinks) await window.mrlatte.allowWorkspaceLinks();
      else toast.error("This workspace links to files on disk", { description: "Open it in the MRLatte desktop app to load them." });
    }
    const readEntry = async (entry, fallbackName) => {
      if (entry?.file) return entry.file;   // an undo snapshot holds the File itself
      if (entry?.b64) return base64ToFile(entry.b64, entry.name || fallbackName);
      if (!entry?.path) return null;
      try {
        const r = await window.mrlatte?.readOpenFile?.(entry.path);
        if (r?.ok) {
          if (entry.size && r.size && r.size !== entry.size) changed.push(entry.path);
          return new File([r.bytes], entry.name || fallbackName);
        }
      } catch (_e) { /* treated as moved */ }
      moved.push(entry.path);
      return null;
    };
    // Base volume first: the view settings and layers below sit on it. A
    // workspace saved on the template switches back to the template. One saved
    // before bases were stored (pre-0.5.0) with a custom base can't bring it
    // back, so say so rather than silently showing the wrong one.
    if (ws.base?.file && viewerRef.current?.getBaseFile?.() === ws.base.file) {
      // An undo snapshot whose base is still the one loaded: nothing to reload.
      // (If it was replaced since, the next branch loads the snapshot's again.)
    } else if (ws.base?.dicom?.path) {
      await restoreDicomBase(ws.base.dicom, moved);
    } else if (ws.base?.b64 || ws.base?.path || ws.base?.file) {
      const file = await readEntry(ws.base, "base.nii.gz");
      if (file) await handleBaseUpload(file, { fullPath: ws.base.path });
    } else if (!ws.label || ws.label === BASE_VOLUME.name) {
      if (baseLabelRef.current !== BASE_VOLUME.name) await handleResetBase();
    } else if (baseLabelRef.current !== ws.label) {
      toast.warning("Base volume not restored", {
        description: `This workspace was saved before MRLatte stored base volumes. It was made on "${ws.label}": load that file as the base to match it.`,
      });
    }
    // View settings
    const v = ws.view || {};
    // A workspace without its own view (older ones) opens as Preferences say.
    setSliceType(v.sliceType ?? getPref("startLayout"));
    setCrosshair(v.crosshair ?? getPref("startCrosshair"));
    if (v.crosshairWidth != null) setCrosshairWidth(v.crosshairWidth);
    if (v.crosshairColor) setCrosshairColor(v.crosshairColor);
    // Item 102 (6a): v.clipEnabled is new (workspaces saved after this
    // change); older files only have clipDepth, where >= 0.6 meant "off" (the
    // previous overloaded sentinel — see the state declarations above).
    if (v.clipEnabled !== undefined) {
      setClipEnabled(!!v.clipEnabled);
      setClipDepth(v.clipDepth ?? 0);
    } else {
      const wasEngaged = v.clipDepth != null && v.clipDepth < 0.6;
      setClipEnabled(wasEngaged);
      setClipDepth(wasEngaged ? v.clipDepth : 0);
    }
    setClipAz(v.clipAz ?? 0);
    setClipEl(v.clipEl ?? 0);
    // v.tractRender is new
    // (workspaces saved after this change); older workspace files lack this
    // key entirely, same "older files lack this key" case as clipEnabled
    // above. Merge over DEFAULT_TRACT_RENDER (rather than replace) so a file
    // saved before a later field existed (e.g. pre-A3 slabEnabled removal)
    // still yields a complete, current-shape object.
    setTractRender({ ...DEFAULT_TRACT_RENDER, ...(v.tractRender || {}) });
    setAsymmetric(!!v.asymmetric);
    if (v.largeSlice) setLargeSlice(v.largeSlice);
    setBaseVisible(v.baseVisible ?? true);
    viewerRef.current?.setBaseVisible(v.baseVisible ?? true);
    if (v.baseOpacity != null) { setBaseOpacity(v.baseOpacity); viewerRef.current?.setBaseOpacity(v.baseOpacity); }
    if (v.baseColormap) { setBaseColormap(v.baseColormap); viewerRef.current?.setBaseColormap(v.baseColormap); }
    setBaseColormapInvert(!!v.baseColormapInvert);
    if (v.baseColorbarOn != null) { setBaseColorbarOn(!!v.baseColorbarOn); viewerRef.current?.setBaseColorbarVisible(!!v.baseColorbarOn); }
    if (v.baseCalMin != null && v.baseCalMax != null) handleBaseCalRange(null, v.baseCalMin, v.baseCalMax);
    // The base's hand adjustment; none puts it back where its file has it
    // (an undo snapshot can keep the same base with a different adjustment).
    handleBaseTransform(null, v.baseTransform || IDENTITY_TRANSFORM);
    // View chrome (v3): missing on older files → keep current defaults.
    // An undo snapshot leaves the panels and the appearance as they are now.
    if (!ws.memory) {
      setSidebarCollapsed(!!v.sidebarCollapsed);
      setTopbarCollapsed(!!v.topbarCollapsed);
    }
    if (v.dragMode) setDragMode(v.dragMode);
    setRadiological(!!v.radiological);
    setSagittalNoseLeft(!!v.sagittalNoseLeft);
    setWhiteBackground(!!v.whiteBackground);
    if (v.orientationLabels != null) setOrientationLabels(!!v.orientationLabels);
    if (!ws.memory && (v.theme === "light" || v.theme === "dark")) setTheme(v.theme);
    if (v.activeOrientation != null && v.activeOrientation >= 0 && v.activeOrientation <= 2) {
      lastOrientationRef.current = v.activeOrientation;
      setActiveOrientation(v.activeOrientation);
    }
    // Measurements + midline landmark (v3).
    setMeasurements(Array.isArray(ws.measurements) ? ws.measurements : []);
    setLandmark(ws.landmark || null);
    setPins(Array.isArray(ws.pins) ? ws.pins : []);

    // Re-add user volumes from embedded bytes, then restore per-layer
    // visibility + threshold/colour ranges (a load defaults to visible).
    const newIds = {};      // saved layer id -> id it was re-added under (for notes)
    for (const l of ws.userLayers || []) {
      const f = ws.files?.[l.id];
      if (!f?.b64 && !f?.path && !f?.file) continue;
      const file = await readEntry(f, `${l.type}.nii.gz`);
      if (!file) continue;
      // The layer keeps its own name (a copy, a saved network map, a
      // longitudinal difference), not its file's; an undo snapshot also
      // doesn't toast every layer it puts back.
      const newId = await addUserFile(file, l.type, {
        colormap: l.colormap, opacity: l.opacity, fullPath: f.path, noEffect: !ws.memory,
        ...(typeof l.name === "string" && l.name && { name: l.name }),
        ...(ws.memory && { quiet: true }),
      });
      if (!newId) continue;
      newIds[l.id] = newId;
      if (typeof l.calMin === "number" && typeof l.calMax === "number") handleCalRangeChange(newId, l.calMin, l.calMax);
      if (typeof l.colorMin === "number" && typeof l.colorMax === "number") handleColorRangeChange(newId, l.colorMin, l.colorMax);
      if (l.colorLocked) handleColorLockChange(newId, true);
      if (l.transform) await handleUserTransform(newId, l.transform);
      // Hidden directly, as handleUserToggle's hide branch does: the toggle
      // looks the layer up in this render's userLayers, which doesn't hold the
      // one just added, so it used to come back visible.
      if (l.visible === false) {
        viewerRef.current?.setOverlayOpacity(newId, 0);
        setUserLayers((p) => p.map((x) => (x.id === newId ? { ...x, visible: false } : x)));
      }
    }

    // Restore standard atlases that were visible. Saved ids are resolved
    // through the registry's aliases: a workspace written before the atlas
    // revamp holds "ho_cort"/"hcp1065"/"visfAtlas", which are now
    // harvard_oxford_cort/hcp1065_tracts/visfatlas.
    for (const [savedId, s] of Object.entries(ws.atlasState || {})) {
      if (!s?.visible) continue;
      const cfg = resolveAtlas(savedId);
      if (!cfg) continue;          // that atlas has since been uninstalled
      await handleAtlasToggle(cfg.id);
      if (typeof s.opacity === "number") handleAtlasOpacity(cfg.id, s.opacity);
      if (s.colormap) handleAtlasColormap(cfg.id, s.colormap);
    }
    // Restore retinotopy layers that were visible
    for (const r of ALL_RETINOTOPY_LAYERS) {
      if (ws.retState?.[r.id]?.visible) {
        await handleRetToggle(r.id);
        const s = ws.retState[r.id];
        if (typeof s.opacity === "number") handleRetOpacity(r.id, s.opacity);
        if (s.colormap) handleRetColormap(r.id, s.colormap);
      }
    }
    // The unsaved drawing (v6 workspaces), on the base it was drawn on.
    if (ws.drawing?.file) await viewerRef.current?.loadDrawingFromVolume?.(ws.drawing.file);
    else if (ws.drawing?.b64) await viewerRef.current?.loadDrawingFromVolume?.(base64ToFile(ws.drawing.b64, "drawing.nii.gz"));
    // Layer notes, re-keyed to the layers' new ids.
    if (ws.notes && typeof ws.notes === "object") {
      const notes = {};
      for (const [id, text] of Object.entries(ws.notes)) notes[newIds[id] || id] = text;
      setLayerNotes(notes);
    }
    if (Array.isArray(ws.mniLibrary)) setMniLibrary(ws.mniLibrary);
    if (ws.mosaic) {
      if (ws.mosaic.axis) setMosaicAxis(ws.mosaic.axis);
      if (ws.mosaic.count) setMosaicCount(ws.mosaic.count);
      if (ws.mosaic.rows) setMosaicRows(ws.mosaic.rows);
      if (ws.mosaic.gap) setMosaicGap(ws.mosaic.gap);
    }
    if (ws.crosshairMM) viewerRef.current?.setCrosshairMM?.(...ws.crosshairMM);
    if (moved.length) {
      toast.error(`${moved.length === 1 ? "A file has" : `${moved.length} files have`} moved`, {
        description: `Not found where this workspace expects ${moved.length === 1 ? "it" : "them"}: ${moved.join(" · ")}. Everything else was restored.`,
        duration: 20000,
      });
    }
    if (changed.length) {
      toast.warning("Some files changed since the workspace was saved", { description: changed.join(" · "), duration: 12000 });
    }
    if (!ws.memory) toast.success("Workspace restored");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearAllOverlays]);

  applyWorkspaceRef.current = applyWorkspace;

  // ===== App undo: Clear all, Remove layer =====
  // Both snapshot the scene first (getWorkspaceSnapshot "memory") and push it on
  // a stack of the last UNDO_LIMIT (lib/appUndo.js). The toast's Undo lasts 5 s;
  // Edit > Undo (the menu command) reaches the same stack for as long as the
  // snapshot stays on it. Restoring is applyWorkspace, so what a workspace does
  // not hold does not come back: tracts, and the drawing's own undo history.
  const [clearAllOpen, setClearAllOpen] = useState(false);
  const clearCancelRef = useRef(null);
  const undoStackRef = useRef([]);
  const [appCanUndo, setAppCanUndo] = useState(false);
  const undoBusyRef = useRef(false);
  const undoAppRef = useRef(null);
  const clearedCommitRef = useRef(null);
  useEffect(() => {
    clearedCommitRef.current?.();
    clearedCommitRef.current = null;
  }, [clearNonce]);
  const setUndoStack = (stack) => {
    undoStackRef.current = stack;
    setAppCanUndo(stack.length > 0);
  };
  // Say what was done, with an Undo for `snapshot` (the state before it).
  const offerUndo = (message, snapshot) => {
    if (!snapshot) { toast.success(message); return; }
    setUndoStack(pushUndo(undoStackRef.current, snapshot));
    toast(message, { ...undoToastOptions(), action: { label: "Undo", onClick: () => undoAppRef.current?.(snapshot) } });
  };
  // Restores the newest snapshot, or `snapshot` itself (a toast's Undo; anything
  // newer goes with it). Clears first and waits for React to commit that, so
  // applyWorkspace runs from a render that already shows everything cleared:
  // its atlas / retinotopy toggles read their state from the render they were
  // called in and would switch a still-visible one off.
  const undoApp = async (snapshot) => {
    if (undoBusyRef.current) return;
    const taken = takeUndo(undoStackRef.current, snapshot);
    if (!taken) return;
    undoBusyRef.current = true;
    setUndoStack(taken.rest);
    try {
      const committed = new Promise((resolve) => { clearedCommitRef.current = resolve; });
      await clearAllOverlays();
      await committed;
      await applyWorkspaceRef.current(taken.entry);
      toast.success("Restored");
    } catch (e) {
      toast.error("Undo failed", { description: e?.message });
    } finally {
      undoBusyRef.current = false;
    }
  };
  undoAppRef.current = undoApp;
  // Ctrl/Cmd+Z undoes the last removal or Clear all, as the Edit menu says;
  // while drawing, DrawingPanel's own Ctrl+Z undoes strokes instead.
  const drawingActiveRef = useRef(drawingActive);
  drawingActiveRef.current = drawingActive;
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
      if (isTypingTarget(e.target)) return;
      if (drawingActiveRef.current) return;
      e.preventDefault();
      undoAppRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // A tract loaded after a snapshot would be lost by restoring it (snapshots
  // don't hold tracts), so a new tract invalidates the stack like a new layer.
  const tractCountRef = useRef(tractLayers.length);
  useEffect(() => {
    if (tractLayers.length > tractCountRef.current && !undoBusyRef.current) setUndoStack([]);
    tractCountRef.current = tractLayers.length;
  }, [tractLayers.length]);
  const confirmClearAll = async () => {
    setClearAllOpen(false);
    let snapshot = null;
    try { snapshot = await getWorkspaceSnapshot("memory"); } catch (_e) { /* cleared without an undo */ }
    await clearAllOverlays();
    offerUndo("Cleared all overlays", snapshot);
  };

  // Save asks how: links (small, default) or everything embedded (SaveWorkspaceDialog).
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const handleSaveWorkspace = () => setSaveDialogOpen(true);
  const saveWorkspaceAs = async (mode) => {
    setSaveDialogOpen(false);
    try {
      const snap = await getWorkspaceSnapshot(mode);
      const ok = await saveWorkspace(snap);
      if (ok) toast.success(mode === "link" ? "Workspace saved (links to the files)" : "Workspace saved (self-contained)");
    } catch (e) {
      toast.error("Save failed", { description: e?.message });
    }
  };
  // What the save dialog lists as included either way, and the embedded size.
  const saveDialogInfo = useMemo(() => {
    if (!saveDialogOpen) return { alwaysEmbedded: [], embedBytes: 0 };
    const always = [];
    let bytes = 0;
    if (viewerRef.current?.isDrawingEmpty?.() === false) always.push("the unsaved drawing");
    for (const l of userLayers) {
      const c = userFileCache.current[l.id];
      const src = c && (c.original || c.file);
      if (!src) continue;
      bytes += src.size;
      if (!(c.diskPath && src === c.loaded)) always.push(l.name);
    }
    const baseFile = viewerRef.current?.getBaseFile?.();
    if (baseFile && baseLabel !== BASE_VOLUME.name) {
      bytes += baseFile.size;
      if (!baseFullPath && !baseDicom) always.push(`the base (${baseLabel})`);
    }
    return { alwaysEmbedded: always, embedBytes: Math.round(bytes * 1.34) };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveDialogOpen]);
  const handleOpenWorkspace = async () => {
    try {
      const ws = await openWorkspace();
      if (ws) await applyWorkspace(ws);
    } catch (e) {
      toast.error("Open failed", { description: e?.message });
    }
  };

  // Item 104: right-drag over the 3D render tile rotates the CLIP PLANE (the
  // render camera is niivue's native left-drag and is untouched by this).
  // NiivueViewer emits pixel DELTAS, folded in here with functional setState
  // so the drag always continues from the sliders' current values — that is
  // what makes slider→drag as seamless as drag→slider (previously the drag
  // read the camera as its base and snapped back to the last drag's angles).
  // Both axes wrap over a FULL 360° turn into [-180, 180) so a sustained drag
  // never sticks at an end stop. Elevation gets the same period as azimuth
  // because the plane normal is sph2cartDeg(az + 180, el), which is continuous
  // and 360°-periodic in elevation too — the old -90..90 clamp is exactly what
  // made vertical drags stick at a pole (see the el slider's range below).
  const handleClipRotateDelta = useCallback((dAz, dEl) => {
    setClipAz((prev) => wrapTurn(prev + dAz));
    setClipEl((prev) => wrapTurn(prev + dEl));
  }, []);
  // Right-drag windowing of the base: the readout follows every move; the base
  // card (its Window range and Level / Width sliders, and so workspaces) follows
  // too, at most once per animation frame so a drag never re-renders the
  // dashboard per pointer event, and takes the final window at the end.
  const windowHudRef = useRef(null);
  const windowFrameRef = useRef({ raf: 0, pending: null });
  const flushBaseWindow = useCallback(() => {
    const f = windowFrameRef.current;
    f.raf = 0;
    const w = f.pending;
    f.pending = null;
    if (!w) return;
    setBaseOverlayMeta((p) => (p.cal_min === w.lo && p.cal_max === w.hi ? p : { ...p, cal_min: w.lo, cal_max: w.hi }));
  }, []);
  const handleWindowDrag = useCallback((info) => {
    windowHudRef.current?.update(info);
    const f = windowFrameRef.current;
    f.pending = { lo: info.lo, hi: info.hi };
    if (info.phase === "end") {
      if (f.raf) cancelAnimationFrame(f.raf);
      flushBaseWindow();
    } else if (!f.raf) {
      f.raf = requestAnimationFrame(flushBaseWindow);
    }
  }, [flushBaseWindow]);
  useEffect(() => () => { if (windowFrameRef.current.raf) cancelAnimationFrame(windowFrameRef.current.raf); }, []);

  // ===== Side effects =====
  // Item 102 (6a): clipEnabled owns on/off; pass niivue's out-of-volume depth
  // (2) to disengage when off, the real -0.6..0.6 clipDepth value otherwise.
  useEffect(() => {
    const d = clipEnabled ? clipDepth : 2;
    viewerRef.current?.setClipPlane(d, clipAz, clipEl);
  }, [clipEnabled, clipDepth, clipAz, clipEl]);

  // Push the global tractography render settings to the viewer on
  // every change. setTractRenderOptions patches a live ref read inside the
  // drawMesh3D wrapper each frame — never a rebuild.
  useEffect(() => { viewerRef.current?.setTractRenderOptions(tractRender); }, [tractRender]);

  useEffect(() => {
    const el = canvasWrapperRef.current;
    if (!el) return;
    // Ctrl+scroll over the canvas → zoom the 2D views. Plain scroll falls
    // through to NiiVue for 2D-tile slice navigation. Item 102 (6b): NiiVue's
    // OWN sliceScroll3D (which plain scroll over the render tile used to
    // reach) is overridden in NiivueViewer.jsx's setup effect to always zoom
    // the 3D render and never step the clip plane's depth — so scroll no
    // longer needs to be swallowed here at all; the item-61 render-tile
    // swallow this replaced is gone along with the stale-closure refs it
    // needed (showClipSettingsRef/clipEngagedRef). Capture phase +
    // preventDefault only for the ctrl case and the mosaic strip, so plain
    // scroll (2D slice nav, 3D zoom) is never blocked elsewhere.
    // Mosaic: scroll (or a sideways trackpad scroll) slides the strip one
    // tile at a time — up/right = forward, like ↑ — and Shift+scroll changes
    // the gap between tiles (up = wider). Chromium turns Shift+wheel into a
    // horizontal delta on Windows, so Shift is what decides, not the axis.
    // Deltas are accumulated so a trackpad's stream of small deltas steps at
    // a similar rate to a mouse notch (~100) instead of once per event.
    const mosaicAcc = { move: 0, gap: 0 };
    const handleWheel = (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        viewerRef.current?.zoom2D(e.deltaY > 0 ? -1 : 1);
        return;
      }
      if (sliceTypeRef.current !== "mosaic" || asymmetricRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      const gap = e.shiftKey;
      const k = gap ? "gap" : "move";
      // Normalised so a positive step always means forward / wider: wheel-up
      // (deltaY < 0) and scroll-right (deltaX > 0) both count as positive.
      mosaicAcc[k] += gap
        ? -(e.deltaY || e.deltaX)
        : (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY);
      if (Math.abs(mosaicAcc[k]) < 40) return;
      const dir = Math.sign(mosaicAcc[k]);
      mosaicAcc[k] = 0;
      if (gap) setMosaicGap((g) => Math.min(MOSAIC_GAP_MAX, Math.max(MOSAIC_GAP_MIN, g + dir)));
      else viewerRef.current?.shiftMosaic(dir);
    };
    el.addEventListener('wheel', handleWheel, { passive: false, capture: true });
    return () => el.removeEventListener('wheel', handleWheel, { capture: true });
  }, []);  // empty deps: single stable registration; viewerRef.current is always live
  useEffect(() => { viewerRef.current?.setCrosshair(crosshair); }, [crosshair]);
  useEffect(() => {
    viewerRef.current?.setCrosshairStyle({
      width: crosshair ? crosshairWidth : 0,
      color: CROSSHAIR_RGBA[crosshairColor] || CROSSHAIR_RGBA.white,
    });
  }, [crosshair, crosshairWidth, crosshairColor]);
  // Apply asymmetric layout whenever toggle or largeSlice changes
  useEffect(() => {
    if (!viewerReady) return;
    viewerRef.current?.setAsymmetricLayout(asymmetric ? largeSlice : null);
  }, [asymmetric, largeSlice, viewerReady]);
  // Mosaic strip on/off + settings. Declared after the asymmetric effect so,
  // when asymmetric is switched off over mosaic, the strip is re-applied
  // after setAsymmetricLayout has restored the plain layout.
  useEffect(() => {
    if (!viewerReady) return;
    viewerRef.current?.setMosaic(sliceType === "mosaic" && !asymmetric
      ? { axis: mosaicAxis, count: mosaicCount, rows: mosaicRows, gapMM: mosaicGap }
      : null);
  }, [sliceType, asymmetric, mosaicAxis, mosaicCount, mosaicRows, mosaicGap, viewerReady]);
  // Push view state to the viewer whenever it changes (and once ready).
  useEffect(() => { if (viewerReady) viewerRef.current?.setRadiologicalConvention(radiological); }, [radiological, viewerReady]);
  useEffect(() => { if (viewerReady) viewerRef.current?.setSagittalNoseLeft(sagittalNoseLeft); }, [sagittalNoseLeft, viewerReady]);
  useEffect(() => { if (viewerReady) viewerRef.current?.setBaseColormapInvert(baseColormapInvert); }, [baseColormapInvert, viewerReady, baseLabel]);
  useEffect(() => { if (viewerReady) viewerRef.current?.setOrientationLabels(orientationLabels); }, [orientationLabels, viewerReady]);
  useEffect(() => { if (viewerReady) viewerRef.current?.setDragMode(dragMode); }, [dragMode, viewerReady]);
  // Desktop app: a hidden sidebar (collapsed, or focus mode) lets the window
  // shrink below its usual minimum width — electron.js owns the sizes.
  // No-op in the browser build (no window.mrlatte).
  useEffect(() => {
    window.mrlatte?.setSidebarOpen?.(!(effectiveSidebarCollapsed || focusMode));
  }, [effectiveSidebarCollapsed, focusMode]);
  // Auto-switch brushMode when sliceType CHANGES: multiplanar and asymmetric
  // switch to 3D (sphere stamps span slices naturally); single-slice views
  // switch to 2D (flat disc on the visible slice). Only reacts to an ACTUAL
  // transition (prevSliceTypeRef differs from the current value) so the
  // session's overall DEFAULT is 2D regardless of which view the app opens
  // into. A plain "have I run yet" boolean latch does NOT work here:
  // React.StrictMode (index.js) double-invokes effects on mount in dev, so
  // the first invocation would flip a boolean latch and the SECOND
  // (StrictMode's simulated remount, same render, same sliceType) would then
  // slip through and override the default anyway. Comparing against the
  // previous VALUE is invariant to how many times the effect fires for the
  // same sliceType, so it stays correct under StrictMode too.
  const prevSliceTypeForBrushRef = useRef(sliceType);
  useEffect(() => {
    if (prevSliceTypeForBrushRef.current === sliceType) return;
    prevSliceTypeForBrushRef.current = sliceType;
    const is3DDefault = sliceType === "multiplanar" || sliceType === "asymmetric";
    setBrushMode(is3DDefault ? "3D" : "2D");
  }, [sliceType]);
  // Push measurement markers (3D spheres + 2D slice markers + segments) to the
  // viewer whenever the list or landmark changes — driven here (not in the
  // panel) so markers persist even when the Measurements section is collapsed.
  useEffect(() => {
    if (!viewerReady) return;
    const { points, edges } = measurementsToMarkers(measurements, landmark, pins);
    viewerRef.current?.setMeasurementPoints?.(points, edges);
  }, [measurements, landmark, pins, viewerReady]);

  // ===== Keyboard shortcuts =====
  const shortcuts = useMemo(() => {
    // setAsymmetric outside the updater: updaters must be pure (React may run them twice).
    const cycleSlice = (step) => {
      setAsymmetric(false);
      setSliceType((cur) => {
        const idx = SLICE_MODES.findIndex((m) => m.id === cur);
        return SLICE_MODES[(idx + step + SLICE_MODES.length) % SLICE_MODES.length].id;
      });
    };
    // Axis for nv.moveCrosshairInVox: 0=sagittal(X), 1=coronal(Y), 2=axial(Z).
    // Single-view modes always step that view; the multiplanar grid steps
    // whichever view was last clicked or scrolled in (lastOrientationRef).
    // Asymmetric mode always steps the biggest window (largeSlice) — returns
    // null when the biggest window is the 3D render (no 2D slice axis).
    const currentStepAxis = () => {
      if (asymmetricRef.current) {
        const big = largeSliceRef.current;
        const acs = big === "axial" ? 0 : big === "coronal" ? 1 : big === "sagittal" ? 2 : null;
        return acs == null ? null : 2 - acs;
      }
      const st = sliceTypeRef.current;
      const axCorSag =
        st === "axial" ? 0 : st === "coronal" ? 1 : st === "sagittal" ? 2 : lastOrientationRef.current;
      return 2 - axCorSag;
    };
    const stepBy = (dir) => {
      // Mosaic tiles don't follow the crosshair, so stepping it would change
      // nothing visible — slide the strip instead, like scrolling over it.
      if (sliceTypeRef.current === "mosaic" && !asymmetricRef.current) {
        viewerRef.current?.shiftMosaic(dir);
        return;
      }
      const ax = currentStepAxis();
      if (ax != null) viewerRef.current?.stepSlice(ax, dir);
    };
    return {
      ArrowUp: () => stepBy(1),
      ArrowDown: () => stepBy(-1),
      PageUp: () => stepBy(1),
      PageDown: () => stepBy(-1),
      // Claimed on the capture-phase listener too (see useKeyboardShortcuts
      // below) — a plain 3D volume just no-ops (stepFrame checks nFrames<=1).
      ArrowLeft: () => stepFrame(-1),
      ArrowRight: () => stepFrame(1),
      "+": () => viewerRef.current?.zoom2D(1),
      "-": () => viewerRef.current?.zoom2D(-1),
      c: () => setCrosshair((v) => !v),
      // Paint mode — delegated to DrawingPanel's own toggle rather than driven
      // here. Enabling is not just setDrawingEnabled(true): it also clears
      // click-to-segment, sets the tool mode and pen type, pushes penValue with
      // `filled` ON, sets the draw opacity, and hands off the crosshair. This
      // shortcut used to do only the first of those, so the pen drew unfilled
      // outlines and the crosshair stayed put.
      //
      // Opening the section first is what MOUNTS DrawingPanel (it unmounts when
      // collapsed, and disables paint mode on the way out — so drawing only
      // ever lives while the section is open). The pending flag is read by the
      // panel's effect on mount, so the request survives that mount.
      d: () => {
        setDrawingSectionOpen(true);
        setDrawTogglePending(true);
      },
      // Both interpolate paths toast on their own when the preconditions aren't
      // met (wrong view, one slice, no drawing), so there's nothing to guard here.
      i: () => viewerRef.current?.interpolateDrawnSlices?.(),
      I: () => viewerRef.current?.interpolateAllDrawnSlices?.(),
      w: () => setDragMode((m) => (m === "windowing" ? "zoom" : m === "zoom" ? "pan" : "windowing")),
      f: () => setFocusMode((v) => !v),
      s: () => takeScreenshotRef.current(),
      S: () => setShowShotOptions(true),
      "[": () => cycleSlice(-1),
      "]": () => cycleSlice(1),
      "1": () => { setAsymmetric(false); setSliceType("axial"); },
      "2": () => { setAsymmetric(false); setSliceType("coronal"); },
      "3": () => { setAsymmetric(false); setSliceType("sagittal"); },
      "0": () => viewerRef.current?.resetZoomPan(),
      "?": () => setShowShortcuts((v) => !v),
    };
    // stepFrame is a stable (empty-deps) useCallback identity, so listing it
    // here doesn't reintroduce the stale-closure risk the other refs guard
    // against.
  }, [stepFrame]);
  useKeyboardShortcuts(shortcuts, { captureKeys: ["ArrowLeft", "ArrowRight"] });

  // ===== Desktop menu (electron.js builds it; no window.mrlatte in the browser) =====
  // Subscribed once; the listener goes through a ref that holds this render's
  // handler, so it never acts on stale state (CLAUDE.md §6).
  const menuCommandRef = useRef(null);
  menuCommandRef.current = (id) => {
    if (id.startsWith("view-")) {
      const mode = id.slice("view-".length);
      if (SLICE_MODES.some((m) => m.id === mode)) { setAsymmetric(false); setSliceType(mode); }
      return;
    }
    switch (id) {
      case "open-workspace": handleOpenWorkspace(); break;
      case "save-workspace": handleSaveWorkspace(); break;
      case "screenshot": takeScreenshotRef.current(); break;
      // While drawing, Undo / Redo are the drawing's own; otherwise Undo is the
      // app stack (Clear all, Remove layer) and there is no app Redo.
      case "undo": if (drawingActive) viewerRef.current?.drawUndo?.(); else undoApp(); break;
      case "redo": if (drawingActive) viewerRef.current?.drawRedo?.(); break;
      case "clear-all": setClearAllOpen(true); break;
      case "toggle-focus": setFocusMode((v) => !v); break;
      case "toggle-crosshair": setCrosshair((c) => !c); break;
      case "toggle-sidebar": if (effectiveSidebarCollapsed) expandSidebar(); else collapseSidebar(); break;
      case "toggle-toolbar": setTopbarCollapsed((v) => !v); break;
      case "appearance-system": setAppearance("system"); break;
      case "appearance-light": setAppearance("light"); break;
      case "appearance-dark": setAppearance("dark"); break;
      case "shortcuts": setShowShortcuts(true); break;
      case "preferences": setShowPreferences(true); break;
      default: break;
    }
  };
  useEffect(() => {
    const off = window.mrlatte?.onMenuCommand?.((id) => menuCommandRef.current?.(id));
    return () => { if (typeof off === "function") off(); };
  }, []);

  // Asymmetric is a view choice: coming from a single 2D view, that view
  // becomes the large one; from Multiplanar + 3D, the highlighted view (the
  // 2D view last clicked or scrolled in). (Toolbar and right-click menu.)
  const chooseAsymmetric = () => {
    if (asymmetric) return;
    if (["axial", "coronal", "sagittal"].includes(sliceType)) setLargeSlice(sliceType);
    else if (sliceType === "multiplanar") setLargeSlice(["axial", "coronal", "sagittal"][lastOrientationRef.current] || "axial");
    setAsymmetric(true);
  };

  // ===== Right-click menus (inbox 28 Oct): the image, section headings and
  // rail icons. Each item repeats an existing button, shortcut or menu entry,
  // through the same handlers. (Layer cards have their own, in
  // LayerControlAdvanced.)
  const ctxMenu = useContextMenu();
  // Only a right-click that didn't move opens the image's menu: a right-DRAG
  // zooms / windows / pans, and while drawing it erases, so no menu then.
  // The gate also waits for the release on macOS, where the browser asks for
  // the menu as soon as the button goes down (lib/rightClickGate.js).
  const rightGateRef = useRef(null);
  if (!rightGateRef.current) rightGateRef.current = createRightClickGate();
  const onViewerPointerDown = (e) => {
    if (e.button === 2) rightGateRef.current.down(e.clientX, e.clientY);
  };
  const onViewerPointerUp = (e) => {
    if (e.button !== 2 || !rightGateRef.current.up(e.clientX, e.clientY)) return;
    if (e.target.tagName !== "CANVAS" || drawingActive) return;
    ctxMenu.open({ preventDefault() {}, clientX: e.clientX, clientY: e.clientY }, viewerMenuItems());
  };
  const openViewerMenu = (e) => {
    if (e.target.tagName !== "CANVAS" || drawingActive) { rightGateRef.current.cancel(); return; }
    const verdict = rightGateRef.current.contextmenu(e.clientX, e.clientY);
    if (verdict === "hold") { e.preventDefault(); return; }
    if (verdict === "skip") return;
    ctxMenu.open(e, viewerMenuItems());
  };
  const viewerMenuItems = () => {
    const view = (m) => ({ label: m.label, checked: !asymmetric && sliceType === m.id, onSelect: () => menuCommandRef.current(`view-${m.id}`) });
    return [
      ...SLICE_MODES.filter((m) => m.id !== "mosaic").map(view),
      { label: "Asymmetric", checked: asymmetric, onSelect: chooseAsymmetric },
      view(SLICE_MODES.find((m) => m.id === "mosaic")),
      "-",
      { label: "Crosshair", hint: "C", checked: crosshair, onSelect: () => menuCommandRef.current("toggle-crosshair") },
      { label: "Clip plane", checked: clipEnabled, onSelect: () => setClipEnabled((v) => !v) },
      { label: radiological ? "Switch to neurological (L R)" : "Switch to radiological (R L)", onSelect: () => setRadiological((v) => !v) },
      { label: "Reset zoom and pan", hint: "0", onSelect: () => viewerRef.current?.resetZoomPan() },
      "-",
      { label: "Screenshot", hint: "S", onSelect: () => menuCommandRef.current("screenshot") },
      { label: "Focus mode", hint: "F", checked: focusMode, onSelect: () => menuCommandRef.current("toggle-focus") },
      { label: "Draw mask", hint: "D", onSelect: () => { setDrawingSectionOpen(true); setDrawTogglePending(true); } },
      "-",
      { label: "Clear all…", danger: true, onSelect: () => menuCommandRef.current("clear-all") },
    ];
  };
  const sectionMenuItems = (s, { rail }) => [
    rail
      ? { label: railPeek === s.testId ? `Close ${s.title}` : `Open ${s.title}`, onSelect: () => {
          if (railPeek === s.testId) { setRailPeek(null); return; }
          if (!s.isOpen) s.setOpen(true);
          setRailPeek(s.testId);
        } }
      : { label: s.isOpen ? `Close ${s.title}` : `Open ${s.title}`, onSelect: () => s.setOpen(!s.isOpen) },
    { label: "Open all sections", disabled: openSectionCount === sidebarSections.length, onSelect: () => setAllSectionsOpen(true) },
    { label: "Close all sections", disabled: openSectionCount === 0, onSelect: () => setAllSectionsOpen(false) },
    "-",
    rail ? { label: "Show sidebar", onSelect: expandSidebar } : { label: "Hide sidebar", onSelect: collapseSidebar },
  ];
  // Section headings: the heading button of a section, not anything inside it
  // (a layer card handles its own right-click first and marks it handled).
  const openSectionMenu = (e) => {
    if (e.defaultPrevented) return;
    const header = e.target.closest('[data-testid^="section-"] > button[aria-expanded]');
    const s = header && sidebarSections.find((x) => x.testId === header.parentElement.dataset.testid);
    if (s) ctxMenu.open(e, sectionMenuItems(s, { rail: false }));
  };
  const openRailMenu = (e) => {
    const b = e.target.closest('button[data-testid^="rail-section-"]');
    const s = b && sidebarSections.find((x) => `rail-${x.testId}` === b.dataset.testid);
    if (s) ctxMenu.open(e, sectionMenuItems(s, { rail: true }));
  };
  // What the menu needs to show check marks and enable Undo / Redo.
  useEffect(() => {
    window.mrlatte?.setMenuState?.({
      sidebarVisible: !effectiveSidebarCollapsed,
      toolbarVisible: !topbarCollapsed,
      appearance,
      canUndo: drawingActive || appCanUndo,
      canRedo: drawingActive,
    });
  }, [effectiveSidebarCollapsed, topbarCollapsed, appearance, drawingActive, appCanUndo]);

  // A quality note's Go to (LesionQcDialog, SHOW_PLANE_EVENT): its view large,
  // in the asymmetric layout. Left as it is when that view alone is on show.
  useEffect(() => {
    const onShow = (e) => {
      const name = ["axial", "coronal", "sagittal"][e.detail?.plane];
      if (!name || (!asymmetric && sliceType === name)) return;
      setLargeSlice(name);
      setAsymmetric(true);
    };
    window.addEventListener(SHOW_PLANE_EVENT, onShow);
    return () => window.removeEventListener(SHOW_PLANE_EVENT, onShow);
  }, [asymmetric, sliceType]);

  // Double-click in asymmetric mode → promote the clicked side view
  const handleDoubleClickSlice = useCallback((slice) => {
    if (!asymmetric || !slice) return;
    setLargeSlice(slice);
  }, [asymmetric]);

  // ===== Derived counts =====
  const polarActive = retState.benson_polar_angle?.visible;
  const eccenActive = retState.benson_eccentricity?.visible;
  const lesionLayers = userLayers.filter((l) => l.type === "lesion");
  const roiLayers = userLayers.filter((l) => l.type === "roi");
  const activationLayers = userLayers.filter((l) => l.type === "activation");
  const customAtlases = userLayers.filter((l) => l.type === "atlas");

  // ===== Lesion-aware retinotopy legend =====
  // The unsaved scratch drawing can be analysed directly (no Save round-trip):
  // it shows up in the retinotopy picker as an extra option whenever it holds
  // at least one painted voxel. `drawingHasContent` is refreshed from the
  // viewer's draw-change callback below rather than derived from render state,
  // because the bitmap lives outside React entirely.
  const [drawingHasContent, setDrawingHasContent] = useState(false);
  // Read inside the (mount-once) draw-change subscriber, which must not capture
  // a stale selection — see the "Stale closures" invariant in CLAUDE.md §6.
  const drawingSelectedRef = useRef(false);
  drawingSelectedRef.current = selectedLesionIds.has(DRAWING_LESION_ID);

  useEffect(() => {
    if (!viewerReady) return undefined;
    // Captured so the cleanup unsubscribes from the SAME viewer it subscribed
    // to, rather than whatever viewerRef happens to hold at teardown.
    const viewer = viewerRef.current;
    viewer?.setDrawChangeCallback?.(() => {
      setDrawingHasContent(!!viewer?.getDrawingAsVolume?.());
      // Only re-run the analysis when the drawing is what's being analysed.
      // Without this guard every brush stroke would also recompute the overlap
      // for any real lesion layers that happen to be selected.
      if (drawingSelectedRef.current) setDrawVersion((v) => v + 1);
      // Idle-drawing QC (useLesionQcIdle) piggybacks on this SAME slot rather
      // than registering its own callback — see that hook's doc for why.
      notifyLesionQcDrawChange();
      // A fix preview on show no longer matches a changed drawing.
      cancelFixPreviewIfDrawingChanged();
      scheduleDrawStats();
    });
    return () => viewer?.setDrawChangeCallback?.(null);
    // notifyLesionQcDrawChange is a stable function identity (useLesionQcIdle
    // returns the same ref-backed callback every render) — safe to omit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerReady]);

  // What the retinotopy picker offers: the saved lesion layers, plus the live
  // drawing. The deficit analysis is the ONE consumer that can read an unsaved
  // mask, so this is deliberately NOT folded into `lesionLayers` — Tract
  // Dissection, LNM, and One-Click Summary all resolve a layer id to a cached
  // File, which the scratch drawing has no entry for.
  const retinoLesionOptions = useMemo(() => (
    drawingHasContent
      ? [...lesionLayers, { id: DRAWING_LESION_ID, name: "Current drawing (unsaved)" }]
      : lesionLayers
  ), [lesionLayers, drawingHasContent]);

  // Auto-load polar/eccen atlases (silent, opacity 0) the first time any
  // lesion layer exists. Cheap files; loading once means the legend reflects
  // overlap even when the user hasn't toggled the retinotopy layer on.
  const anyLesion = retinoLesionOptions.length > 0;
  useEffect(() => {
    if (!anyLesion) return;
    ensureRetinotopyLoaded("benson_polar_angle", { silent: true });
    ensureRetinotopyLoaded("benson_eccentricity", { silent: true });
    ensureRetinotopyLoaded("wm_polar_angle", { silent: true });
    ensureRetinotopyLoaded("wm_eccentricity", { silent: true });
  }, [anyLesion, ensureRetinotopyLoaded]);

  // Resolve a picker id to something the overlap maths can read. The drawing
  // id has no niivue volume behind it — it's the scratch bitmap wrapped in the
  // base volume's geometry (see drawingApi.getDrawingAsVolume).
  const lesionVolForId = useCallback((id) => (
    id === DRAWING_LESION_ID
      ? viewerRef.current?.getDrawingAsVolume?.()
      : viewerRef.current?.getVolume?.(id)
  ), []);

  // Drop removed lesions from the picker selection so the analysis stays in sync.
  const lesionIdsKey = retinoLesionOptions.map((l) => l.id).join("|");
  useEffect(() => {
    setSelectedLesionIds((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(retinoLesionOptions.map((l) => l.id));
      let changed = false;
      const next = new Set();
      for (const id of prev) {
        if (live.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [lesionIdsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Per-atlas per-lesion voxel-count maps. Memoized on the set of selected
  // lesion ids + the atlas-load tick. Cheap (~10k voxels) so no worker.
  // viewerRef is a mutable ref, so retAtlasTick, lesionIdsKey and drawVersion
  // are sentinel triggers that force re-evaluation when an atlas (re)loads, the
  // lesion set changes, or the scratch drawing is edited while selected. eslint
  // can't see through them; the deps are intentional.
  const polarCounts = useMemo(() => {
    const atlas = retinoVolume("benson_polar_angle");
    if (!atlas?.img || selectedLesionIds.size === 0) return new Map();
    const maps = [];
    for (const id of selectedLesionIds) {
      const lv = lesionVolForId(id);
      if (lv?.img) maps.push(computeVoxelCounts(lv, atlas));
    }
    return unionCounts(maps);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesionIds, retAtlasTick, lesionIdsKey, drawVersion]);

  const eccenCounts = useMemo(() => {
    const atlas = retinoVolume("benson_eccentricity");
    if (!atlas?.img || selectedLesionIds.size === 0) return new Map();
    const maps = [];
    for (const id of selectedLesionIds) {
      const lv = lesionVolForId(id);
      if (lv?.img) maps.push(computeVoxelCounts(lv, atlas));
    }
    return unionCounts(maps);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesionIds, retAtlasTick, lesionIdsKey, drawVersion]);

  const polarOverlap = useMemo(() => {
    const set = affectedSet(polarCounts, { mode: polarThresh.mode, minVoxels: polarThresh.min });
    const ranges = mergeRanges(set, { wrap: true, maxDeg: 360 });
    const hemifield = classifyHemifield(polarCounts);
    const summary = selectedLesionIds.size === 0
      ? "select a lesion to see overlap"
      : buildSummary({ displayRanges: ranges.displayRanges, hemifield, kind: "polar" });
    return { ...ranges, summary };
  }, [polarCounts, polarThresh, selectedLesionIds.size]);

  const eccenOverlap = useMemo(() => {
    const set = affectedSet(eccenCounts, { mode: eccenThresh.mode, minVoxels: eccenThresh.min });
    const ranges = mergeRanges(set, { wrap: false, maxDeg: 90 });
    const summary = selectedLesionIds.size === 0
      ? "select a lesion to see overlap"
      : buildSummary({ displayRanges: ranges.displayRanges, kind: "eccen" });
    return { ...ranges, summary };
  }, [eccenCounts, eccenThresh, selectedLesionIds.size]);

  // ===== White-matter (template) overlap =====
  // Same machinery as the cortical legend, but against the population
  // white-matter retinotopy maps (wm_polar_angle / wm_eccentricity). These load
  // only when the user toggles the WM layer on (the .nii.gz may be absent), so
  // wmAvailable gates the legend. Thresholds are shared with the cortical legend.
  const wmPolarCounts = useMemo(() => {
    const atlas = retinoVolume("wm_polar_angle");
    if (!atlas?.img || selectedLesionIds.size === 0) return new Map();
    const maps = [];
    for (const id of selectedLesionIds) {
      const lv = lesionVolForId(id);
      if (lv?.img) maps.push(computeVoxelCounts(lv, atlas));
    }
    return unionCounts(maps);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesionIds, retAtlasTick, lesionIdsKey, drawVersion]);

  const wmEccenCounts = useMemo(() => {
    const atlas = retinoVolume("wm_eccentricity");
    if (!atlas?.img || selectedLesionIds.size === 0) return new Map();
    const maps = [];
    for (const id of selectedLesionIds) {
      const lv = lesionVolForId(id);
      if (lv?.img) maps.push(computeVoxelCounts(lv, atlas));
    }
    return unionCounts(maps);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesionIds, retAtlasTick, lesionIdsKey, drawVersion]);

  // True once a WM map is actually loaded (user toggled it on). retAtlasTick is a
  // sentinel so this re-reads the ref after a (un)load.
  const wmAvailable = useMemo(() => {
    return !!(retinoVolume("wm_polar_angle")?.img || retinoVolume("wm_eccentricity")?.img);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retAtlasTick]);

  const wmPolarOverlap = useMemo(() => {
    const set = affectedSet(wmPolarCounts, { mode: polarThresh.mode, minVoxels: polarThresh.min });
    const ranges = mergeRanges(set, { wrap: true, maxDeg: 360 });
    const hemifield = classifyHemifield(wmPolarCounts);
    const summary = selectedLesionIds.size === 0
      ? "select a lesion to see overlap"
      : buildSummary({ displayRanges: ranges.displayRanges, hemifield, kind: "polar" });
    return { ...ranges, summary };
  }, [wmPolarCounts, polarThresh, selectedLesionIds.size]);

  const wmEccenOverlap = useMemo(() => {
    const set = affectedSet(wmEccenCounts, { mode: eccenThresh.mode, minVoxels: eccenThresh.min });
    const ranges = mergeRanges(set, { wrap: false, maxDeg: 90 });
    const summary = selectedLesionIds.size === 0
      ? "select a lesion to see overlap"
      : buildSummary({ displayRanges: ranges.displayRanges, kind: "eccen" });
    return { ...ranges, summary };
  }, [wmEccenCounts, eccenThresh, selectedLesionIds.size]);

  // ===== 2D polar visual-field grid computations =====
  const benson2DGrid = useMemo(() => {
    const pa = retinoVolume("benson_polar_angle");
    const ec = retinoVolume("benson_eccentricity");
    if (!pa?.img || !ec?.img || selectedLesionIds.size === 0) return null;
    const grids = [];
    for (const id of selectedLesionIds) {
      const lv = lesionVolForId(id);
      if (lv?.img) grids.push(computeVoxelCounts2D(lv, pa, ec));
    }
    return unionGrids(grids);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesionIds, retAtlasTick, lesionIdsKey, drawVersion]);

  const wm2DGrid = useMemo(() => {
    const pa = retinoVolume("wm_polar_angle");
    const ec = retinoVolume("wm_eccentricity");
    if (!pa?.img || !ec?.img || selectedLesionIds.size === 0) return null;
    const grids = [];
    for (const id of selectedLesionIds) {
      const lv = lesionVolForId(id);
      if (lv?.img) grids.push(computeVoxelCounts2D(lv, pa, ec));
    }
    return unionGrids(grids);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLesionIds, retAtlasTick, lesionIdsKey, drawVersion]);

  const toggleLesionSelected = (id) => {
    setSelectedLesionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const retActive = Object.values(retState).filter((s) => s.visible).length;
  const stdAtlasActive = standardAtlases.filter((a) => atlasState[a.id]?.visible).length;
  const totalActive =
    retActive + stdAtlasActive +
    userLayers.filter((l) => l.visible).length +
    tractLayers.filter((l) => l.visible).length;

  // Color-bar entries: only CONTINUOUS overlays (lesion, ROI, activation,
  // custom atlas, retinotopy maps). Standard atlases (AAL/HO/Jülich/Destrieux)
  // and Wang max-prob are categorical — skipped per product spec.
  // What the startup splash lists under its bar (SplashScreen). The engine and
  // interface are up by the time this page runs (Electron's loading page
  // covered them); the template and the module check finish independently.
  const splashSteps = useMemo(() => [
    { label: "Analysis engine started", state: "done" },
    { label: "Interface loaded", state: "done" },
    { label: baseLoadFailed ? "Couldn't load the brain template"
        : !viewerReady ? "Loading the brain template…"
        : baseLabel === NO_BASE.name ? "No brain template installed" : `Brain template ready (${baseLabel})`,
      state: baseLoadFailed ? "failed" : viewerReady ? "done" : "active" },
    { label: modulesOk == null ? "Checking installed modules…" : modulesOk ? `Modules checked · ${(manifestModules || []).filter((m) => m.installed).length} installed` : "Modules: backend not answering", state: modulesOk == null ? "active" : "done" },
    { label: viewerReady || baseLoadFailed ? "Viewer ready" : "Preparing the viewer", state: viewerReady || baseLoadFailed ? "done" : "pending" },
  ], [viewerReady, baseLoadFailed, baseLabel, modulesOk, manifestModules]);

  const colorLockCtx = useMemo(
    () => ({ isLocked: (id) => !!overlayMeta[id]?.colorLocked, setLocked: handleColorLockChange }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlayMeta]
  );

  // For the position blocks' "turn about" choice (OverlayTransformControls).
  const transformPivotCtx = useMemo(() => ({ viewerRef, crosshairMM }), [crosshairMM]);

  const colorBarEntries = useMemo(() => {
    const out = [];
    for (const l of userLayers) {
      if (!l.visible) continue;
      const m = overlayMeta[l.id];
      if (!m) continue;
      out.push({
        id: l.id, name: l.name, colormap: l.colormap,
        calMin: m.cal_min,
        calMax: m.cal_max,
        colorMin: m.color_min, colorMax: m.color_max,
        globalMin: m.global_min, globalMax: m.global_max,
        colormapInverted: m.colormapInverted, // item 55 follow-up
        invertThreshold: m.invertThreshold, // item 118: outside-threshold mode flips the dim bands
      });
    }
    for (const r of ALL_RETINOTOPY_LAYERS) {
      const st = retState[r.id];
      // Skip layers that are loaded but not actually shown. One-Click Summary
      // silently loads the polar/eccen maps at opacity 0 purely to compute the
      // deficit grids; without the opacity guard they leaked into the top panel
      // as dead "PolarAng 0 / Eccen 0 / wm_…0" colorbar chips that do nothing.
      if (!st?.visible || !(st.opacity > 0)) continue;
      const m = overlayMeta[r.id];
      if (!m) continue;
      out.push({
        id: r.id, name: r.name, colormap: retState[r.id].colormap,
        calMin: m.cal_min,
        calMax: m.cal_max,
        colorMin: m.color_min, colorMax: m.color_max,
        globalMin: m.global_min, globalMax: m.global_max,
        colormapInverted: m.colormapInverted, // item 55 follow-up
        invertThreshold: m.invertThreshold, // item 118: outside-threshold mode flips the dim bands
      });
    }
    return out;
  }, [userLayers, retState, overlayMeta]);

  // Inspector cards whose layer is gone drop out (a removed lesion or tract);
  // kinds Dashboard doesn't list (atlases, base, retinotopy) stay.
  const inspectedLive = inspected.filter(({ id, kind }) => (kind === "tract" ? tractLayers.some((t) => t.id === id)
    : ["lesion", "roi", "activation", "layer"].includes(kind) ? userLayers.some((l) => l.id === id) : true));
  const inspectorDnd = useDragReorder(inspectedLive.map((x) => x.id),
    (ids) => setInspected((l) => ids.map((id) => l.find((x) => x.id === id)).filter(Boolean)));
  // The cards are portals, so a real drag's events bubble through the React
  // tree of their sidebar row and never reach React handlers on the slot
  // (owner, inbox 25 Nov: "unable to reorder"). The slots listen natively.
  const inspectorDndRef = useRef(inspectorDnd);
  inspectorDndRef.current = inspectorDnd;
  useEffect(() => {
    const NAMES = { dragstart: "onDragStart", dragenter: "onDragEnter", dragover: "onDragOver", drop: "onDrop", dragend: "onDragEnd", keydown: "onKeyDown" };
    const offs = Object.entries(inspectorSlots).filter(([, el]) => el).map(([id, el]) => {
      el.draggable = true;
      const fns = Object.entries(NAMES).map(([type, prop]) => {
        const fn = (e) => inspectorDndRef.current.itemProps(id)[prop](e);
        el.addEventListener(type, fn);
        return [type, fn];
      });
      return () => fns.forEach(([type, fn]) => el.removeEventListener(type, fn));
    });
    return () => offs.forEach((off) => off());
  }, [inspectorSlots]);

  // Command palette (Ctrl+K): the menu's own commands, every sidebar section
  // (a hidden one is shown again first) and the presets.
  const paletteCommands = useMemo(() => {
    if (!showPalette) return [];
    const menu = (id, title, keys) => ({ id, title, group: "Command", keys, run: () => menuCommandRef.current?.(id) });
    const leftOut = getPref("hiddenSections");
    return [
      ...SLICE_MODES.map((m) => menu(`view-${m.id}`, `View: ${m.label}`)),
      menu("toggle-crosshair", "Crosshair on or off", "C"),
      menu("toggle-focus", "Focus mode", "F"),
      menu("screenshot", "Screenshot", "S"),
      { id: "screenshot-options", title: "Screenshot with options…", group: "Command", keys: "Shift S", run: () => setShowShotOptions(true) },
      menu("open-workspace", "Open workspace…"),
      menu("save-workspace", "Save workspace…"),
      menu("undo", "Undo"),
      menu("redo", "Redo"),
      menu("clear-all", "Clear all…"),
      menu("toggle-sidebar", "Show or hide the sidebar"),
      // Resets and the "put back" commands (owner, feel test 25 Nov).
      { id: "reset-zoom", title: "Reset zoom and pan", group: "Command", keys: "0", run: () => viewerRef.current?.resetZoomPan() },
      { id: "reset-window", title: "Reset the window (auto contrast)", group: "Command", run: handleBaseAutoWindow },
      { id: "full-window", title: "Window: full intensity range", group: "Command", run: handleBaseFullWindow },
      { id: "collapse-sidebar", title: "Collapse the sidebar", group: "Command", run: collapseSidebar },
      { id: "expand-sidebar", title: "Expand the sidebar", group: "Command", run: expandSidebar },
      { id: "close-sections", title: "Close all sections", group: "Command", run: () => setAllSectionsOpen(false) },
      { id: "open-sections", title: "Open all sections", group: "Command", run: () => setAllSectionsOpen(true) },
      { id: "panels-home", title: "Put every panel back", group: "Command",
        run: undockAll },
      // Dock stress testing (components/DockTestPanels.jsx; owner, 27 Nov).
      { id: "panels-lock", title: "Lock or unlock the panel layout", group: "Command", keys: "Ctrl Alt L", run: () => writePref("panelsLocked", !getPref("panelsLocked")) },
      ...["left", "right", "top", "bottom"].map((edge) => ({
        id: `dock-hide-${edge}`, title: `Collapse or open the panels ${edge === "left" || edge === "right" ? `to the ${edge} of` : edge === "top" ? "above" : "below"} the viewer`, group: "Command",
        run: () => toggleSide(edge),
      })),
      { id: "layout-save", title: "Save this panel layout (as “Layout n”)", group: "Command",
        run: () => { const n = Object.keys(getPref("savedLayouts") || {}).length + 1; saveLayout(`Layout ${n}`); } },
      ...Object.keys(savedLayouts || {}).map((n) => ({ id: `layout-apply-${n}`, title: `Panel layout: ${n}`, group: "Command", run: () => applyLayout(n) })),
      { id: "dock-test-add", title: "Dock stress test: add 8 test panels", group: "Command", run: () => setTestPanels(8) },
      { id: "dock-test-random", title: "Dock stress test: random layout", group: "Command", run: () => randomLayout() },
      { id: "dock-test-remove", title: "Dock stress test: remove the test panels", group: "Command", run: () => setTestPanels(0) },
      { id: "toggle-radiological", title: "Switch radiological / neurological (R L, L R)", group: "Command", run: () => setRadiological((v) => !v) },
      { id: "flip-nose", title: "Flip the sagittal view (nose left or right)", group: "Command", run: () => setSagittalNoseLeft((v) => !v) },
      menu("toggle-toolbar", "Show or hide the toolbar"),
      menu("preferences", "Preferences…"),
      menu("shortcuts", "Keyboard shortcuts", "?"),
      menu("appearance-light", "Light look"),
      menu("appearance-dark", "Dark look"),
      menu("appearance-system", "Look follows the system"),
      { id: "module-store", title: "Module store", group: "Command", run: () => openStore(null) },
      ...SECTIONS.map((sec) => ({
        id: `open-${sec.id}`,
        title: leftOut.includes(sec.id) ? `Show and open ${sec.title}` : `Open ${sec.title}`,
        group: "Section",
        run: () => {
          if (leftOut.includes(sec.id)) writePref("hiddenSections", leftOut.filter((x) => x !== sec.id));
          if (effectiveSidebarCollapsed) expandSidebar();
          requestAnimationFrame(() => {
            sidebarSections.find((x) => x.testId === sec.id)?.setOpen(true);
            document.querySelector(`[data-testid="${sec.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          });
        },
      })),
      ...allPresets().map((pr) => ({ id: `preset-${pr.id}`, title: `Use preset: ${pr.name}`, group: "Preset", run: () => applyPreset(pr) })),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPalette]);
  return (
    <TransformPivotContext.Provider value={transformPivotCtx}>
    <ColorLockContext.Provider value={colorLockCtx}>
    <DockProvider>
    <div className="flex h-screen w-full flex-col overflow-hidden bg-background text-foreground" data-testid="dashboard-root">
      {window.mrlatte?.isDesktop && !focusMode && (
        <AppTitleBar baseName={baseLabel} onSearch={homeShowing ? undefined : () => setShowPalette(true)} />
      )}
      <div className="relative flex min-h-0 w-full flex-1 overflow-hidden">
      <SplashScreen ready={viewerReady || baseLoadFailed} steps={splashSteps} />
      {/* A page of its own over the whole window below the title bar, the
          sidebar and toolbar frosted out of reach (owner, feel test 25 Nov). */}
      {homeShowing && (
        <HomeScreen onOpenFiles={openDroppedFiles} onDismiss={dismissHome}
          onOpenRecent={(file, fullPath) => handleBaseUpload(file, { fullPath })} />
      )}
      <ContextMenu menu={ctxMenu.menu} onClose={ctxMenu.close} />
      {/* ============ SIDEBAR ============ */}
      {/* Collapsing squeezes the width to 0 and clips overflow rather than
          unmounting the content, so every SidebarSection's open/closed state
          and any in-progress panel input survives collapse/expand. */}
      <aside
        className={`flex-shrink-0 bg-panel flex flex-col overflow-hidden ${
          sidebarDragging || peeking || !sidebarAnimates ? "" : "transition-[width] duration-150"
        } ${peeking ? "absolute bottom-0 left-14 top-0 z-40 border-r border-edge shadow-elev-2" : effectiveSidebarCollapsed || focusMode ? "w-0" : ""}`}
        style={peeking ? { width: RAIL_PEEK_WIDTH } : effectiveSidebarCollapsed || focusMode ? undefined : { width: sidebarShownWidth }}
        data-testid="sidebar"
      >
        <div className="flex flex-col h-full" style={{ width: peeking ? RAIL_PEEK_WIDTH : sidebarShownWidth }}>
          {peekSection && (
            <div className="flex h-11 flex-shrink-0 items-center gap-2 border-b border-border pl-3.5 pr-2" data-testid="rail-peek-header">
              {PeekIcon && <PeekIcon size={15} className="flex-shrink-0" />}
              <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{peekSection.title}</span>
              {peekSection.badge ? <span className="count">{peekSection.badge}</span> : null}
              <button
                onClick={expandSidebar}
                className="icon-btn h-7 w-7"
                title="Keep this panel open beside the viewer"
                aria-label="Keep this panel open beside the viewer"
                data-testid="rail-peek-pin"
              >
                <Pin size={15} />
              </button>
              <button
                onClick={() => setRailPeek(null)}
                className="icon-btn h-7 w-7"
                title="Close the panel (Esc)"
                aria-label="Close the panel"
                data-testid="rail-peek-close"
              >
                <X size={15} />
              </button>
            </div>
          )}
          {/* The sidebar's own row (owner, 10 Nov): a slim row of buttons, which
              ones a preference (Preferences ▸ Sidebar ▸ Header buttons). The
              desktop app's title bar already names MRLatte (its logo's tooltip
              gives the version), so logo, name and version show here only in
              a browser, where there is no title bar. */}
          <div className={`${peeking ? "hidden" : "flex"} h-10 flex-shrink-0 items-center gap-2 border-b border-border pl-3 pr-2`}
            data-testid="sidebar-header">
            {!window.mrlatte?.isDesktop && (
              <>
                <img src={copheLogo} alt="" className="h-6 w-6 flex-shrink-0 rounded-[6px] object-cover" />
                <span className="text-[14px] font-semibold tracking-[-0.01em]">MRLatte</span>
                {process.env.REACT_APP_VERSION && (
                  <a href={`https://github.com/cogneuro-rgb/MRLatte/releases/tag/v${process.env.REACT_APP_VERSION}`}
                    target="_blank" rel="noreferrer"
                    className="font-mono text-[10.5px] text-subtle hover:text-foreground hover:underline whitespace-nowrap"
                    title="MRLatte version: open this release on GitHub" data-testid="app-version">
                    v{process.env.REACT_APP_VERSION}
                  </a>
                )}
              </>
            )}
            <span className="min-w-0 flex-1" />
            <div className="flex flex-shrink-0 items-center gap-0.5" data-testid="sidebar-header-buttons">
              {HEADER_BUTTON_IDS.filter((id) => headerButtons.includes(id)).map((id) => {
                if (id === "modules") return (
                  <React.Fragment key={id}>
        <button
          onClick={() => openStore(null)}
          className="icon-btn relative h-7 w-7 flex-shrink-0"
          title={`${modulesAbsent ? "Module store — some modules are not installed" : "Module store"}${
            totalActive > 0 ? ` · ${totalActive} layer${totalActive === 1 ? "" : "s"} active` : ""}${installingTitle}`}
          aria-busy={modulesInstalling > 0 || undefined}
          data-testid="module-store-open"
        >
          {installingRing}
          <Package size={16} />
          {/* Active-layer count, pinned to the icon like a notification
              badge; the "not installed" dot moves to the bottom corner so
              the two never overlap. */}
          {totalActive > 0 && (
            <span
              className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-panel-active px-[3px] font-mono text-[10px] font-semibold leading-none text-foreground tabular-nums shadow-[0_0_0_2px_hsl(var(--panel))]"
              data-testid="active-count"
            >
              {totalActive}
            </span>
          )}
          {modulesAbsent && (
            <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-warn shadow-[0_0_0_2px_hsl(var(--panel))]" />
          )}
        </button>
                  </React.Fragment>
                );
                const b = {
                  sections: { onClick: () => setAllSectionsOpen(openSectionCount === 0),
                    title: openSectionCount > 0 ? "Collapse all sections" : "Expand all sections",
                    icon: openSectionCount > 0 ? ChevronsDownUp : ChevronsUpDown, testId: "sidebar-sections-toggle" },
                  theme: { onClick: () => setAppearance(theme === "dark" ? "light" : "dark"),
                    title: theme === "dark" ? "Light mode" : "Dark mode", icon: theme === "dark" ? Sun : Moon, testId: "sidebar-theme-toggle" },
                  search: { onClick: () => setShowPalette(true), title: "Search commands, sections and presets (Ctrl+K)", icon: Search, testId: "sidebar-search" },
                  screenshot: { onClick: () => takeScreenshotRef.current(), title: "Screenshot (S)", icon: Camera, testId: "sidebar-screenshot" },
                  focus: { onClick: () => setFocusMode((v) => !v), title: "Focus mode (F)", icon: Maximize2, testId: "sidebar-focus" },
                  shortcuts: { onClick: () => setShowShortcuts(true), title: "Keyboard shortcuts (?)", icon: Keyboard, testId: "sidebar-shortcuts" },
                  preferences: { onClick: () => setShowPreferences(true), title: "Preferences", icon: Settings, testId: "sidebar-preferences" },
                }[id];
                const Icon = b.icon;
                return (
                  <button key={id} type="button" onClick={b.onClick} className="icon-btn h-7 w-7 flex-shrink-0"
                    title={b.title} aria-label={b.title} data-testid={b.testId}>
                    <Icon size={16} />
                  </button>
                );
              })}
              {/* Always here, set apart, in the same top corner as the rail's
                  Expand button (owner, feel test 25 Nov: collapse was at the
                  top and expand at the bottom). */}
              {panelsMoved && (
                <button type="button" onClick={undockAll} className="icon-btn h-7 w-7 flex-shrink-0"
                  title="Put every panel back" aria-label="Put every panel back" data-testid="sidebar-undock-all">
                  <PanelsTopLeft size={16} />
                </button>
              )}
              {/* Named layouts and the layout lock (owner, 27 Nov). */}
              {movablePanelsOn && <DockLayoutsMenu />}
              {movablePanelsOn && (
                <button type="button" onClick={() => writePref("panelsLocked", !panelsLocked)} className="icon-btn h-7 w-7 flex-shrink-0"
                  aria-pressed={!!panelsLocked} data-testid="sidebar-lock-layout"
                  title={panelsLocked ? "The panel layout is locked: click to unlock (Ctrl+Alt+L)" : "Lock the panel layout (Ctrl+Alt+L)"}
                  aria-label={panelsLocked ? "Unlock the panel layout" : "Lock the panel layout"}>
                  {panelsLocked ? <Lock size={15} /> : <LockOpen size={15} />}
                </button>
              )}
              <span className="mx-1 h-4 w-px flex-shrink-0 bg-border" />
              <button type="button" onClick={collapseSidebar} className="icon-btn h-7 w-7 flex-shrink-0 text-foreground"
                title="Collapse sidebar" aria-label="Collapse sidebar" data-testid="sidebar-collapse-toggle">
                <PanelLeftClose size={16} />
              </button>
            </div>
          </div>

          <SidebarSectionsContext.Provider value={sidebarSectionsCtx}>
          <InspectorContext.Provider value={inspectorCtx}>
          <NiftiHeaderContext.Provider value={showLayerHeader}>
          {/* While peeking, only the chosen section shows, without its own
              heading row (the panel header above names it). */}
          {peeking && (
            <style>{`[data-peek-nav] > :not([data-testid="${railPeek}"]) { display: none; }
[data-peek-nav] [data-testid="${railPeek}-toggle"], [data-peek-nav] [data-testid="${railPeek}-close"] { display: none; }
[data-peek-nav] > [data-testid="${railPeek}"] { margin: 0; border-color: transparent; background: transparent; }`}</style>
          )}
          <nav ref={sectionsNavRef} aria-label="Sections" className={`flex-1 overflow-y-auto thin-scroll px-2 py-2.5 ${customOrder ? "flex flex-col" : ""}`} data-peek-nav={peeking || undefined}
            onContextMenu={openSectionMenu}>
          {!customOrder && !groupAway("Volumes") && <SidebarGroup>Volumes</SidebarGroup>}
          {/* === 1. Base Volume === */}
          <BaseVolumeSection
            viewerReady={viewerReady}
            baseLabel={baseLabel}
            baseVisible={baseVisible}
            baseOpacity={baseOpacity}
            baseColormap={baseColormap}
            baseColormapInvert={baseColormapInvert}
            baseFullPath={baseFullPath}
            baseOverlayMeta={baseOverlayMeta}
            baseColorbarOn={baseColorbarOn}
            histograms={histograms}
            requestHistogram={requestHistogram}
            handleBaseVisibilityToggle={handleBaseVisibilityToggle}
            handleBaseOpacity={handleBaseOpacity}
            handleBaseColormap={handleBaseColormap}
            handleBaseColormapInvert={(_, on) => setBaseColormapInvert(!!on)}
            handleBaseCalRange={handleBaseCalRange}
            baseTransform={baseTransform}
            handleBaseTransform={handleBaseTransform}
            handleBaseFullWindow={handleBaseFullWindow}
            handleBaseAutoWindow={handleBaseAutoWindow}
            handleBaseColorbarToggle={handleBaseColorbarToggle}
            handleBaseUpload={handleBaseUpload}
            handleDicomImport={handleDicomImport}
            dicomProgress={dicomProgress}
            dicomJob={dicomJob}
            setDicomJob={setDicomJob}
            loadedSeriesId={loadedSeriesId}
            setLoadedSeriesId={setLoadedSeriesId}
            loadDicomSeries={loadDicomSeries}
            dicomDownload={dicomDownload}
            handleResetBase={handleResetBase}
            templateMissing={templateMissing}
            layerNotes={layerNotes}
            onNotesChange={handleNotesChange}
          />

          {/* === 2. Lesion Masks === */}
          <LesionMasksSection
            lesionSectionOpen={lesionSectionOpen}
            setLesionSectionOpen={setLesionSectionOpen}
            lesionLayers={lesionLayers}
            addUserFile={addUserFile}
            viewerRef={viewerRef}
            standardAtlases={standardAtlases}
            ensureAtlasRegions={ensureAtlasRegions}
            ensureAtlasLoaded={ensureAtlasLoaded}
            userFileCache={userFileCache}
            overlayMeta={overlayMeta}
            handleUserEdit={handleUserEdit}
            handleUserDuplicate={handleUserDuplicate}
            handleUserDownload={handleUserDownload}
            handleUserToggle={handleUserToggle}
            handleUserOpacity={handleUserOpacity}
            handleUserColormap={handleUserColormap}
            handleUserColormapInvert={handleUserColormapInvert}
            handleUserClipChange={handleUserClipChange}
            handleUserTransform={handleUserTransform}
            handleUserRemove={handleUserRemove}
            handleCalRangeChange={handleCalRangeChange}
            handleColorRangeChange={handleColorRangeChange}
            handleAutoColorRange={handleAutoColorRange}
            handleAutoThreshold={handleAutoThreshold}
            handleIgnoreZeroChange={handleIgnoreZeroChange}
            handleInvertThresholdChange={handleInvertThresholdChange}
            histograms={histograms}
            requestHistogram={requestHistogram}
            thresholdVolumes={thresholdVolumes}
            scheduleThresholdVolume={scheduleThresholdVolume}
            selectedLesionIds={selectedLesionIds}
            layerNotes={layerNotes}
            onNotesChange={handleNotesChange}
            qcMni={lesionQcMni}
            onOpenReport={openReportFor}
          />

          {/* === 2a. Draw / Mask (freehand + spherical ROI in one editable drawing) === */}
          <SidebarSection title="Draw mask" icon={PencilRuler} testId="section-drawing"
            open={drawingSectionOpen} onOpenChange={setDrawingSectionOpen}>
            <DrawingPanel
              viewerRef={viewerRef}
              baseName={baseLabel}
              baseIsMni={lesionQcMni}
              crosshair={crosshair}
              onToggleCrosshair={() => setCrosshair((v) => !v)}
              onCrosshairOff={() => setCrosshair(false)}
              onSetCrosshair={(v) => setCrosshair(v)}
              onSaveDrawing={async (file, name) => {
                // After an Edit, the saved layer takes the edited one's look,
                // re-applied the way a workspace restore does (applyWorkspace).
                const style = editingStyleRef.current;
                editingStyleRef.current = null;
                const id = await addUserFile(file, "lesion", {
                  name, ...(style && { colormap: style.colormap, opacity: style.opacity }),
                });
                if (!id) return id;
                if (style) {
                  const r = rangesToReapply(style, viewerRef.current?.getOverlayInfo?.(id)?.global_max);
                  if (r.cal) handleCalRangeChange(id, ...r.cal);
                  if (r.color) handleColorRangeChange(id, ...r.color);
                  if (style.colorLocked) handleColorLockChange(id, true);
                  if (style.colormapInverted) handleUserColormapInvert(id, true);
                }
                setDrawingSectionOpen(false);
                setLesionSectionOpen(true);
                scrollSectionIntoView("section-lesion");
                // Its card opens in the inspector and comes into view there
                // (owner, feel test 25 Nov).
                if (inspectorOn) {
                  openInInspector(id, "lesion");
                  setTimeout(() => document.querySelector(`[data-testid="inspector-slot-${id}"]`)
                    ?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 250);
                }
                return id;
              }}
              clearNonce={clearNonce}
              editingSaveName={editingSaveName}
              editNonce={editNonce}
              brushMode={brushMode}
              onBrushModeChange={setBrushMode}
              onDrawingActiveChange={setDrawingActive}
              onToolChange={setActiveTool}
              scrollIntoView={() => scrollSectionIntoView("section-drawing")}
              drawTogglePending={drawTogglePending}
              onDrawToggleHandled={() => setDrawTogglePending(false)}
            />
          </SidebarSection>

          {/* === 4. Activation Maps === */}
          <ActivationMapsSection
            open={activationSectionOpen}
            onOpenChange={setActivationSectionOpen}
            autoExpandId={activationAutoExpandId}
            onUploaded={setActivationAutoExpandId}
            activationLayers={activationLayers}
            addUserFile={addUserFile}
            overlayMeta={overlayMeta}
            layerLabelAtlas={layerLabelAtlas}
            handleLayerLabelAtlasChange={handleLayerLabelAtlasChange}
            handleUserToggle={handleUserToggle}
            handleUserOpacity={handleUserOpacity}
            handleUserColormap={handleUserColormap}
            handleUserColormapInvert={handleUserColormapInvert}
            handleUserClipChange={handleUserClipChange}
            handleUserTransform={handleUserTransform}
            handleUserRemove={handleUserRemove}
            handleCalRangeChange={handleCalRangeChange}
            handleColorRangeChange={handleColorRangeChange}
            handleAutoColorRange={handleAutoColorRange}
            handleAutoThreshold={handleAutoThreshold}
            handleIgnoreZeroChange={handleIgnoreZeroChange}
            handleInvertThresholdChange={handleInvertThresholdChange}
            histograms={histograms}
            requestHistogram={requestHistogram}
            thresholdVolumes={thresholdVolumes}
            scheduleThresholdVolume={scheduleThresholdVolume}
            viewerRef={viewerRef}
            standardAtlases={standardAtlases}
            atlasRegions={atlasRegions}
            ensureAtlasLoaded={ensureAtlasLoaded}
            layerNotes={layerNotes}
            onNotesChange={handleNotesChange}
          />

          {/* === 4a. Tractography (sits between Activation Maps and Tract Dissection) === */}
          <TractographySection
            open={tractSectionOpen}
            onOpenChange={setTractSectionOpen}
            autoExpandId={tractAutoExpandId}
            tractLayers={tractLayers}
            tractLoading={tractLoading}
            tractLoadError={tractLoadError}
            setTractLoadError={setTractLoadError}
            handleTractUpload={handleTractUpload}
            cancelTractLoad={cancelTractLoad}
            handleTractRemove={handleTractRemove}
            handleTractColorMode={handleTractColorMode}
            handleTractSolidColor={handleTractSolidColor}
            handleTractOpacity={handleTractOpacity}
            buildTractReportModelFor={buildTractReportModelFor}
            tractRender={tractRender}
            handleTractRenderChange={handleTractRenderChange}
            handleTractVisible={handleTractVisible}
            handleTractClip={handleTractClip}
            layerNotes={layerNotes}
            onNotesChange={handleNotesChange}
          />

          {!customOrder && !groupAway("Analysis") && <SidebarGroup>Analysis</SidebarGroup>}
          {/* === 4a. Report: one place for a lesion's report (inbox 2 Nov) === */}
          <ReportSection
            open={reportSectionOpen}
            onOpenChange={setReportSectionOpen}
            lesionLayers={lesionLayers}
            reportLesionId={reportLesionId}
            setReportLesionId={setReportLesionId}
            viewerRef={viewerRef}
            standardAtlases={standardAtlases}
            atlasState={atlasState}
            ensureAtlasRegions={ensureAtlasRegions}
            ensureAtlasLoaded={ensureAtlasLoaded}
            userFileCache={userFileCache}
            ensureRetinotopyLoaded={ensureRetinotopyLoaded}
            retinoVolume={retinoVolume}
            polarThresh={polarThresh}
            allRetinotopyLayers={ALL_RETINOTOPY_LAYERS}
          />
          {/* === 4b. Tract Dissection === */}
          <SidebarSection title="Tract dissection" icon={GitBranch} testId="section-tract-dissect" capability="dissect" open={tractDissectSectionOpen} onOpenChange={setTractDissectSectionOpen} keepMounted>
            {/* Needs the 673 MB whole-brain tractogram; without it the panel is
                replaced by the module install prompt (see ModuleGate). */}
            <ModuleGate capability="dissect" label="Tract dissection">
              <TractDissectionPanel
                viewerRef={viewerRef}
                lesionLayers={lesionLayers}
                userFileCache={userFileCache}
                onSaveTract={(meshName, displayName, meta) => {
                  handleSaveTract(meshName, displayName, meta);
                  setTractAutoExpandId(meshName);
                  setTractDissectSectionOpen(false);
                  setTractSectionOpen(true);
                  scrollSectionIntoView("section-tracts");
                }}
              />
            </ModuleGate>
          </SidebarSection>

          {/* === 4c. Lesion Network Mapping (degree-adjusted) === */}
          <SidebarSection title="Lesion network mapping" icon={Network} testId="section-lnm" capability="lnm" open={lnmSectionOpen} onOpenChange={setLnmSectionOpen} keepMounted>
            {/* Needs the 131 MB normative connectome bundle. */}
            <ModuleGate capability="lnm" label="Lesion network mapping">
              <DaLnMapperPanel
                viewerRef={viewerRef}
                lesionLayers={lesionLayers}
                userFileCache={userFileCache}
                clearNonce={clearNonce}
                onSaveActivation={async (file, name) => {
                  const id = await handleSaveLnmActivation(file, name);
                  if (id) setActivationAutoExpandId(id);
                  setLnmSectionOpen(false);
                  setActivationSectionOpen(true);
                  scrollSectionIntoView("section-activation");
                  return id;
                }}
              />
            </ModuleGate>
          </SidebarSection>

          {/* === 5b. Measurements & Window === */}
          <SidebarSection title="Measurements & window" icon={Ruler} testId="section-measure" defaultOpen={false}>
            <MeasurePanel viewerRef={viewerRef} crosshairMM={crosshairMM}
              lesionLayers={lesionLayers} roiLayers={roiLayers} activationLayers={activationLayers}
              measurements={measurements} setMeasurements={setMeasurements}
              landmark={landmark} setLandmark={setLandmark}
              pins={pins} setPins={setPins}
              crosshairValues={crosshairValues} crosshairLabels={crosshairLabels} />
          </SidebarSection>

          {/* === 9. Longitudinal === */}
          <SidebarSection title="Longitudinal" icon={GitCompareArrows} testId="section-longitudinal" capability="longitudinal" defaultOpen={false}>
            <LongitudinalPanel
              onDiffLoaded={(file, opts) => addUserFile(file, "activation", { ...opts, name: `Longitudinal difference · ${new Date().toLocaleDateString()}` })}
            />
          </SidebarSection>

          {!customOrder && !groupAway("Reference") && <SidebarGroup>Reference</SidebarGroup>}
          {/* === 6. Atlases === */}
          <AtlasesSection
            stdAtlasActive={stdAtlasActive}
            customAtlases={customAtlases}
            atlasState={atlasState}
            handleAtlasToggle={handleAtlasToggle}
            handleAtlasOpacity={handleAtlasOpacity}
            handleAtlasColormap={handleAtlasColormap}
            addUserFile={addUserFile}
            overlayMeta={overlayMeta}
            handleUserToggle={handleUserToggle}
            handleUserOpacity={handleUserOpacity}
            handleUserColormap={handleUserColormap}
            handleUserColormapInvert={handleUserColormapInvert}
            handleUserClipChange={handleUserClipChange}
            handleUserRemove={handleUserRemove}
            handleCalRangeChange={handleCalRangeChange}
            handleColorRangeChange={handleColorRangeChange}
            handleAutoColorRange={handleAutoColorRange}
            handleAutoThreshold={handleAutoThreshold}
            handleIgnoreZeroChange={handleIgnoreZeroChange}
            handleInvertThresholdChange={handleInvertThresholdChange}
            histograms={histograms}
            requestHistogram={requestHistogram}
            thresholdVolumes={thresholdVolumes}
            scheduleThresholdVolume={scheduleThresholdVolume}
            layerNotes={layerNotes}
            onNotesChange={handleNotesChange}
            standardAtlases={standardAtlases}
            atlasRegions={atlasRegions}
            ensureAtlasRegions={ensureAtlasRegions}
            reorderAtlases={reorderAtlases}
            openAtlasManager={openAtlasManager}
            handleAtlasClipChange={handleAtlasClipChange}
            onAtlasNavigate={handleAtlasNavigate}
            onAtlasRegionMask={handleAtlasRegionMask}
            onAtlasRegionColors={handleAtlasRegionColors}
            onAtlasIsolate={handleAtlasIsolate}
            atlasIsolate={atlasIsolate}
          />

          {/* === 7. Retinotopy === */}
          <RetinotopySection
            retActive={retActive}
            overlayMeta={overlayMeta}
            retState={retState}
            handleRetToggle={handleRetToggle}
            handleRetOpacity={handleRetOpacity}
            handleRetColormap={handleRetColormap}
            handleCalRangeChange={handleCalRangeChange}
            handleColorRangeChange={handleColorRangeChange}
            handleAutoColorRange={handleAutoColorRange}
            handleAutoThreshold={handleAutoThreshold}
            handleIgnoreZeroChange={handleIgnoreZeroChange}
            handleInvertThresholdChange={handleInvertThresholdChange}
            histograms={histograms}
            requestHistogram={requestHistogram}
            thresholdVolumes={thresholdVolumes}
            scheduleThresholdVolume={scheduleThresholdVolume}
            lesionLayers={retinoLesionOptions}
            lesionPickerOpen={lesionPickerOpen}
            setLesionPickerOpen={setLesionPickerOpen}
            selectedLesionIds={selectedLesionIds}
            toggleLesionSelected={toggleLesionSelected}
            bensonViewMode={bensonViewMode}
            setBensonViewMode={setBensonViewMode}
            bensonVfMap2dRef={bensonVfMap2dRef}
            benson2DGrid={benson2DGrid}
            polarOverlap={polarOverlap}
            polarThresh={polarThresh}
            setPolarThresh={setPolarThresh}
            polarActive={polarActive}
            baseLabel={baseLabel}
            eccenOverlap={eccenOverlap}
            eccenThresh={eccenThresh}
            setEccenThresh={setEccenThresh}
            eccenInverted={eccenInverted}
            handleEccenInvert={handleEccenInvert}
            eccenActive={eccenActive}
            wmAvailable={wmAvailable}
            wmVfMap2dRef={wmVfMap2dRef}
            wm2DGrid={wm2DGrid}
            wmPolarOverlap={wmPolarOverlap}
            wmEccenOverlap={wmEccenOverlap}
            layerNotes={layerNotes}
            onNotesChange={handleNotesChange}
          />


          <DockedGroup style={customOrder ? { order: SECTION_IDS.length } : undefined} />
          <p className="px-2.5 pb-1 pt-4 text-[11.5px] leading-relaxed text-subtle" style={customOrder ? { order: SECTION_IDS.length } : undefined}>
            Atlases: AAL · Harvard-Oxford · Jülich (white matter). Retinotopy: Benson 2014 + Wang 2015. Cerebellum excluded in retinotopy.
          </p>
          </nav>
          </NiftiHeaderContext.Provider>
          </InspectorContext.Provider>
          </SidebarSectionsContext.Provider>
          </div>
      </aside>
      {/* Drag handle: sits between the sidebar and the viewer, doubling as
          the sidebar's right border (the border moved here from <aside>). */}
      {!effectiveSidebarCollapsed && !focusMode && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuenow={sidebarWidth}
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          tabIndex={0}
          onPointerDown={handleSidebarHandlePointerDown}
          onPointerMove={handleSidebarHandlePointerMove}
          onPointerUp={endSidebarDrag}
          onPointerCancel={endSidebarDrag}
          onDoubleClick={handleSidebarHandleDoubleClick}
          onKeyDown={handleSidebarHandleKeyDown}
          className={`flex-shrink-0 w-1.5 border-r cursor-col-resize touch-none transition-colors focus:outline-none ${
            sidebarDragging
              ? "bg-muted-foreground/30 border-muted-foreground"
              : "bg-transparent border-border hover:bg-muted-foreground/20 hover:border-muted-foreground focus:bg-muted-foreground/20"
          }`}
          title="Drag to resize sidebar (double-click to reset)"
          data-testid="sidebar-resize-handle"
        />
      )}
      {effectiveSidebarCollapsed && !focusMode && (
        <nav
          aria-label="Sections"
          className="order-first flex w-14 flex-shrink-0 flex-col items-center gap-[3px] overflow-y-auto border-r border-border bg-panel py-2.5 thin-scroll"
          data-testid="sidebar-rail"
          onContextMenu={openRailMenu}
        >
          {/* Decorative: no alt text, which showed as a clipped "MR" in the
              28 px box whenever the image wasn't painted yet (inbox 6 Nov).
              The name is the tooltip. */}
          <img
            src={copheLogo}
            alt=""
            title={process.env.REACT_APP_VERSION ? `MRLatte ${process.env.REACT_APP_VERSION}` : "MRLatte"}
            className="mb-2 h-7 w-7 flex-shrink-0 rounded-[7px] object-cover"
          />
          {/* At the top, where Collapse sidebar is in the open sidebar. */}
          <button
            onClick={expandSidebar}
            className="icon-btn mb-1.5 h-8 w-8 flex-shrink-0 text-foreground"
            title="Expand sidebar"
            aria-label="Expand sidebar"
            data-testid="sidebar-expand-toggle"
          >
            <PanelLeftOpen size={17} />
          </button>
          {(customOrder ? [...sidebarSections].sort((a, b) => a.order - b.order) : sidebarSections).map((s) => {
            const Icon = s.icon;
            const on = railPeek === s.testId;
            return (
              <React.Fragment key={s.id}>
                <button
                  onClick={() => {
                    if (on) { setRailPeek(null); return; }
                    if (!s.isOpen) s.setOpen(true);
                    setRailPeek(s.testId);
                  }}
                  title={s.gatePill ? `${s.title} · ${s.gatePill}` : s.title}
                  aria-label={s.title}
                  aria-pressed={on}
                  className={`relative grid h-9 w-10 flex-shrink-0 place-items-center rounded-lg transition-colors ${
                    on ? "bg-panel-active text-foreground shadow-[inset_0_0_0_1px_hsl(var(--edge))]" : "text-muted-foreground hover:bg-panel-hover hover:text-foreground"
                  }`}
                  data-testid={`rail-${s.testId}`}
                >
                  {Icon && <Icon size={17} className={s.unavailable ? "opacity-50" : ""} />}
                  {s.badge ? (
                    <span className="absolute right-0.5 top-0.5 grid h-3.5 min-w-[14px] place-items-center rounded-full bg-panel-active px-[3px] font-mono text-[10px] leading-none text-foreground">
                      {s.badge}
                    </span>
                  ) : null}
                  {/* Hollow ring: this section still needs a module. */}
                  {s.unavailable && (
                    <span className="absolute bottom-[5px] right-[5px] h-1.5 w-1.5 rounded-full shadow-[0_0_0_1.5px_hsl(var(--subtle-foreground))]" />
                  )}
                </button>
                {!customOrder && RAIL_BREAKS.has(s.testId) && <span className="my-1.5 h-px w-6 flex-shrink-0 bg-border" />}
              </React.Fragment>
            );
          })}
          <span className="flex-1" />
          <button onClick={() => openStore(null)} className="icon-btn relative h-8 w-8 flex-shrink-0" title={`Module store${installingTitle}`} aria-label="Module store"
            aria-busy={modulesInstalling > 0 || undefined} data-testid="rail-module-store">
            {installingRing}
            <Package size={17} />
            {modulesAbsent && (
              <span className="absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-warn shadow-[0_0_0_2px_hsl(var(--panel))]" />
            )}
          </button>
        </nav>
      )}

      {/* ============ MAIN VIEWER ============ */}
      {/* The backdrop matches the canvas's clear colour (NiivueViewer's
          `backColor`): black by default, white with the optional white
          background, so no halo shows round the render.
          Files dropped anywhere on the viewer are opened by the app (named,
          listed, classified as base or overlay) — onDropCapture runs before
          niivue's own canvas listener, which would swallow the event. */}
      {/* Movable panels (components/Movable.jsx, lib/dockTree.js): the space
          beside the sidebar is one layout tree of tiles, the viewer one of
          them; the toolbar's own lanes stay inside the viewer's tile. */}
      <DockTree className="flex min-h-0 min-w-0 flex-1" viewer={
      <div className="flex h-full min-h-0 w-full min-w-0">
      <DockLane side="left" />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <main
        className={`flex-1 flex flex-col min-h-[160px] min-w-[240px] ${whiteBackground ? "bg-white" : "bg-black"} relative`}
        data-testid="viewer-main"
        onDragOverCapture={(e) => {
          if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }
        }}
        onDropCapture={(e) => {
          const files = Array.from(e.dataTransfer?.files || []);
          if (!files.length) return;
          e.preventDefault();
          e.stopPropagation();
          openDroppedFiles(files);
        }}
      >
        {/* Focus/presentation mode: a single floating control to exit, no other chrome. */}
        {focusMode && (
          <button
            onClick={() => setFocusMode(false)}
            className="absolute top-2 right-2 z-20 flex items-center gap-1.5 rounded-md border border-white/20 bg-black/60 px-2.5 py-1.5 text-[12px] font-medium text-[#E6E1D9] transition-colors hover:border-white/50 hover:text-[#F3EFE8]"
            title="Exit focus mode (F)"
            data-testid="focus-exit"
          >
            <Minimize2 size={12} /> Exit focus
          </button>
        )}
        {focusMode ? null : topbarCollapsed ? (
          <button
            onClick={() => setTopbarCollapsed(false)}
            className="flex w-full items-center justify-center gap-2 border-b border-border bg-panel py-1 text-muted-foreground hover:text-foreground hover:bg-panel-hover transition-colors"
            title="Show toolbar"
            data-testid="topbar-expand-toggle"
          >
            <PanelTopOpen size={13} />
          </button>
        ) : (
        <Movable kind="toolbar" title="Toolbar" size={{ w: 380 }}>
        {({ grip, floating, docked, home }) => {
        // Beside the viewer it is a vertical strip of icons (owner, 10 Nov),
        // which an expand button widens to show the names.
        const vertical = docked === "left" || docked === "right";
        return (
        <div role="toolbar" aria-label="View" aria-orientation={vertical ? "vertical" : "horizontal"} data-testid="topbar"
          ref={toolbarCrowdingRef}
          data-vertical={vertical ? "" : undefined} data-expanded={vertical && toolbarExpanded ? "" : undefined}
          data-side={docked || undefined}
          className={`toolbar group/tb flex min-h-12 flex-wrap items-center gap-[3px] bg-panel p-2 ${
            floating ? ""
            : vertical ? `h-full ${docked === "left" ? "border-r" : "border-l"} border-border`
            : docked === "bottom" ? "border-t border-border"
            : "border-b border-border"}`}>
          {grip}
          {home && <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/tb:opacity-100">{home}</span>}
          {vertical && (
            <button type="button" className="tb-i tb-expand" onClick={() => setToolbarExpanded(!toolbarExpanded)}
              aria-pressed={toolbarExpanded} title={toolbarExpanded ? "Icons only" : "Show names"}
              aria-label={toolbarExpanded ? "Icons only" : "Show names"} data-testid="toolbar-expand">
              {toolbarExpanded === (docked === "left") ? <ChevronsLeft size={15} /> : <ChevronsRight size={15} />}
            </button>
          )}
          <div className="tb-seg">
            {SLICE_MODES.map((m) => {
              const Icon = m.icon;
              const active = sliceType === m.id && !asymmetric;
              return (
                <React.Fragment key={m.id}>
                  {/* Asymmetric (1 large + 3 stacked side views) is one of the
                      view choices, just left of Mosaic. */}
                  {m.id === "mosaic" && (
                    <button
                      onClick={chooseAsymmetric}
                      className="tb-b"
                      aria-pressed={asymmetric}
                      aria-label="Asymmetric layout"
                      data-testid="slice-mode-asymmetric"
                      title="Asymmetric: one large + three stacked side views. Double-click a side to promote."
                    >
                      <Columns3 size={14} />
                      <span className="tb-long">Asymmetric</span>
                    </button>
                  )}
                  <button onClick={() => { setAsymmetric(false); setSliceType(m.id); }}
                    className="tb-b" aria-pressed={active} title={m.label} data-testid={`slice-mode-${m.id}`}>
                    {m.showIcon && <Icon size={14} />}
                    <span className="tb-long">{m.short}</span>
                    {m.tiny && <span className="tb-short">{m.tiny}</span>}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
          {/* Which way the nose points in every sagittal tile (a turn of the
              view to the head's other side, so the A/P letters swap with it —
              not a mirror). An action, so it sits beside the view picker, not
              in it: the picker only holds choices. */}
          <button
            onClick={() => setSagittalNoseLeft((v) => !v)}
            className="tb-i w-[24px]"
            title={`Sagittal: nose points ${sagittalNoseLeft ? "left" : "right"}. Click to face it ${sagittalNoseLeft ? "right" : "left"}.`}
            aria-label={`Sagittal nose points ${sagittalNoseLeft ? "left" : "right"}; click to flip`}
            data-testid="sagittal-nose-flip"
            data-nose={sagittalNoseLeft ? "left" : "right"}
          >
            <NoseFlipIcon left={sagittalNoseLeft} />
          </button>
          {/* Radiological / neurological, back beside the nose button (owner,
              feel test 25 Nov): it also shows at a glance which way left is.
              The theme stays in Preferences ▸ General. */}
          <button
            onClick={() => setRadiological((v) => !v)}
            className="tb-i w-auto px-1.5"
            data-testid="radiological-toggle"
            data-convention={radiological ? "radiological" : "neurological"}
            title={radiological
              ? "Radiological: the patient's right is on the screen's left (R L). Click for neurological (L R)."
              : "Neurological: the patient's left is on the screen's left (L R). Click for radiological (R L)."}
            aria-label={radiological ? "Radiological (R L); click for neurological" : "Neurological (L R); click for radiological"}
          >
            <span className="font-mono text-[11.5px] tracking-[0.12em]">{radiological ? "R L" : "L R"}</span>
          </button>
          <span className="tb-sep" />
          {/* Right-drag mode: left-click is always crosshair (when not
              drawing); this toggle only changes what right-drag does: Window /
              Zoom / Pan (always clickable; clicking any of them while
              drawing exits draw mode) + a locked 4th "Right-drag: Erase"
              indicator while drawing is active. */}
          <div className="tb-seg" data-testid="drag-mode-toggle" title="Right-drag: window, zoom or pan. Left-click always moves the crosshair.">
            {[
              { id: "windowing", icon: Contrast, label: "Window" },
              { id: "zoom", icon: ZoomIn, label: "Zoom" },
              { id: "pan", icon: Move, label: "Pan" },
            ].map((m) => {
              const Icon = m.icon;
              const active = dragMode === m.id;
              return (
                <button key={m.id} onClick={() => {
                    setDragMode(m.id);
                    if (drawingActive) viewerRef.current?.setDrawingEnabled?.(false);
                  }}
                  className="tb-i"
                  aria-pressed={active && !drawingActive}
                  aria-label={`Right-drag: ${m.label}`}
                  data-testid={`drag-mode-${m.id}`}
                  title={`Right-drag: ${m.label}`}>
                  <Icon size={15} />
                </button>
              );
            })}
            {/* 4th indicator: visible only in draw mode, locked to "Erase" */}
            {drawingActive && (
              <button
                className="tb-i cursor-default"
                aria-pressed="true"
                data-testid="drag-mode-draw-erase"
                title="Right-drag: Erase (active while drawing)"
                tabIndex={-1}
              >
                <Pencil size={15} />
              </button>
            )}
          </div>
          {/* Not centred any more (owner, feel test 25 Nov: dropped). */}
          <span className="flex-1" />
          {/* Jump the crosshair to a typed MNI coordinate. Routes through the
              shared setCrosshairMM navigation primitive (same as the atlas
              region buttons / visfAtlas jump / workspace restore). */}
          <GotoMniInput current={crosshairMM} onGo={(x, y, z) => viewerRef.current?.setCrosshairMM?.(x, y, z)} />
          <div className="relative flex" ref={crosshairSettingsRef}>
            <button onClick={() => setCrosshair((c) => !c)}
              className="tb-i"
              aria-pressed={crosshair}
              aria-label="Crosshair"
              title="Crosshair (C)"
              data-testid="crosshair-toggle">
              <CrosshairIcon size={16} />
            </button>
            <button
              onClick={() => { setShowCrosshairSettings((v) => !v); setShowClipSettings(false); }}
              className="tb-c"
              aria-expanded={showCrosshairSettings}
              title="Crosshair style options"
              data-testid="crosshair-settings-toggle"
            ><ChevronDown size={12} /></button>
            {showCrosshairSettings && (
              <div className="popover absolute right-0 top-full z-50 mt-1.5 w-56 space-y-3 p-3" data-testid="crosshair-settings-panel">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="cap text-subtle">Thickness</span>
                    <EditableNumber value={crosshairWidth} min={1} max={5} integer onCommit={setCrosshairWidth} label="Crosshair thickness"
                      className="font-mono text-[11.5px] text-foreground">{crosshairWidth}</EditableNumber>
                  </div>
                  <Slider value={[crosshairWidth]} min={1} max={5} step={1}
                    onValueChange={(v) => setCrosshairWidth(v[0])}
                    className="cursor-pointer" aria-label="Crosshair thickness" data-testid="crosshair-width" />
                </div>
                <div className="space-y-1.5">
                  <span className="cap text-subtle">Colour</span>
                  <div className="flex flex-wrap gap-2">
                    {[
                      { key: "white",  bg: "bg-white"        },
                      { key: "red",    bg: "bg-red-500"      },
                      { key: "yellow", bg: "bg-yellow-400"   },
                      { key: "cyan",   bg: "bg-cyan-400"     },
                      { key: "green",  bg: "bg-green-400"    },
                    ].map(({ key, bg }) => (
                      <button
                        key={key}
                        onClick={() => setCrosshairColor(key)}
                        aria-pressed={crosshairColor === key}
                        className={`h-6 w-6 rounded-full ${bg} transition-opacity ${crosshairColor === key ? "ring-2 ring-foreground ring-offset-2 ring-offset-popover" : "opacity-60 hover:opacity-100"}`}
                        data-testid={`crosshair-color-${key}`}
                        title={key}
                      />
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2 border-t border-border pt-2.5 text-[12.5px] text-muted-foreground">
                  <span className="flex-1">Orientation labels</span>
                  <Switch
                    checked={orientationLabels}
                    onCheckedChange={setOrientationLabels}
                    label="Orientation labels"
                    testId="orientation-labels-toggle"
                  />
                </div>
              </div>
            )}
          </div>
          <div className="relative flex" data-testid="clip-plane-control" ref={clipSettingsRef}>
            <button
              onClick={() => setClipEnabled((v) => !v)}
              className="tb-i"
              aria-pressed={clipEnabled}
              aria-label="Clip plane"
              data-testid="clip-plane-toggle"
              title="Clip plane — cut away part of the 3D render"
            >
              <Scissors size={16} />
            </button>
            <button
              onClick={() => { setShowClipSettings((v) => !v); setShowCrosshairSettings(false); }}
              className="tb-c"
              aria-expanded={showClipSettings}
              title="Clip plane options"
              data-testid="clip-plane-settings-toggle"
            ><ChevronDown size={12} /></button>
            {showClipSettings && (
              <div className="popover absolute right-0 top-full z-50 mt-1.5 w-64 space-y-3 p-3" data-testid="clip-plane-settings-panel">
                <div className="flex items-center gap-2">
                  <span className="w-[68px] flex-shrink-0 text-[12px] text-muted-foreground">Depth</span>
                  <Slider value={[clipDepth]} min={-0.6} max={0.6} step={0.02}
                    onValueChange={(v) => setClipDepth(v[0])}
                    className="flex-1 cursor-pointer" aria-label="Clip depth" data-testid="clip-plane-slider" />
                  <EditableNumber value={clipDepth} min={-0.6} max={0.6} onCommit={setClipDepth} label="Clip depth"
                    className="w-10 text-right font-mono text-[11.5px] tabular-nums text-foreground">
                    {clipDepth.toFixed(2)}
                  </EditableNumber>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-[68px] flex-shrink-0 text-[12px] text-muted-foreground">Azimuth</span>
                  <Slider value={[clipAz]} min={-180} max={180} step={5}
                    onValueChange={(v) => setClipAz(v[0])}
                    className="flex-1 cursor-pointer" aria-label="Clip azimuth" data-testid="clip-az-slider" />
                  <EditableNumber value={clipAz} min={-180} max={180} onCommit={setClipAz} label="Clip azimuth"
                    className="w-10 text-right font-mono text-[11.5px] tabular-nums text-foreground">{Math.round(clipAz)}°</EditableNumber>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-[68px] flex-shrink-0 text-[12px] text-muted-foreground">Elevation</span>
                  {/* Item 104: -180..180, not -90..90. The clip-plane normal
                      is sph2cartDeg(az+180, el), whose period in elevation is
                      360° — so only a full-turn range lets a sustained
                      right-drag wrap seamlessly instead of sticking at a pole
                      (a -90..90 fold would flip the plane to the far side). */}
                  <Slider value={[clipEl]} min={-180} max={180} step={5}
                    onValueChange={(v) => setClipEl(v[0])}
                    className="flex-1 cursor-pointer" aria-label="Clip elevation" data-testid="clip-el-slider" />
                  <EditableNumber value={clipEl} min={-180} max={180} onCommit={setClipEl} label="Clip elevation"
                    className="w-10 text-right font-mono text-[11.5px] tabular-nums text-foreground">{Math.round(clipEl)}°</EditableNumber>
                </div>
                <button
                  onClick={() => { setClipDepth(0); setClipAz(0); setClipEl(0); }}
                  className="btn-mini"
                  data-testid="clip-plane-reset"
                >Reset</button>
                <div className="text-[11.5px] leading-relaxed text-subtle">
                  Depth 0 = centred · azimuth and elevation track the render's own rotation while dragged (right-drag) · the clip button toggles it on and off, values persist
                </div>
              </div>
            )}
          </div>
          <span className="tb-sep" />
          <button
            onClick={() => setFocusMode(true)}
            className="tb-i"
            aria-label="Focus mode"
            data-testid="focus-mode-toggle"
            title="Focus mode: hide all panels (F)"
          >
            <Minimize2 size={16} />
          </button>
          <button onClick={() => takeScreenshotRef.current()}
            className="tb-i"
            aria-label="Screenshot"
            title="Screenshot (S)"
            data-testid="screenshot-button">
            <Camera size={16} />
          </button>
          <button onClick={() => setClearAllOpen(true)}
            className="tb-i hover:!text-destructive"
            aria-label="Clear all overlays"
            title="Clear all overlays, atlases and tracts"
            data-testid="clear-all-overlays">
            <Trash2 size={16} />
          </button>
          <span className="tb-sep" />
          <button onClick={handleOpenWorkspace}
            className="tb-b"
            data-testid="workspace-open" title="Restore a saved workspace file">
            <FolderOpen size={14} /><span className="tb-long">Open</span>
          </button>
          <button onClick={handleSaveWorkspace}
            className="tb-b bg-panel-active text-foreground shadow-[inset_0_0_0_1px_hsl(var(--edge))]"
            data-testid="workspace-save" title="Save the current workspace (scan, overlays, settings) to a file">
            <Save size={14} /><span className="tb-long">Save</span>
          </button>
          {/* The less-used actions, kept out of the row (HIG toolbars: don't crowd). */}
          <div className="relative flex" ref={moreRef}>
            <button
              onClick={() => setShowMore((v) => !v)}
              className={`tb-i ${showMore ? "bg-panel-active text-foreground" : ""}`}
              aria-label="More"
              aria-haspopup="true"
              aria-expanded={showMore}
              title="More"
              data-testid="toolbar-more-toggle"
            >
              <MoreHorizontal size={16} />
            </button>
            {showMore && (
              <div className="popover absolute right-0 top-full z-50 mt-1.5 w-56 space-y-0.5 p-1.5" data-testid="toolbar-more-panel">
                <button
                  onClick={() => { setShowPreferences(true); setShowMore(false); }}
                  className="tb-b w-full justify-start"
                  aria-label="Preferences"
                  data-testid="preferences-toggle"
                  title={window.mrlatte ? "Preferences (Ctrl+,)" : "Preferences"}
                >
                  <SlidersHorizontal size={15} />
                  <span>Preferences</span>
                </button>
                <button
                  onClick={() => { setShowShortcuts(true); setShowMore(false); }}
                  className="tb-b w-full justify-start"
                  aria-label="Keyboard shortcuts"
                  data-testid="shortcuts-help-toggle"
                  title="Keyboard shortcuts (?)"
                >
                  <Keyboard size={15} />
                  <span>Keyboard shortcuts</span>
                </button>
                <button
                  onClick={() => { setTopbarCollapsed(true); setShowMore(false); }}
                  className="tb-b w-full justify-start"
                  aria-label="Hide toolbar"
                  title="Hide toolbar"
                  data-testid="topbar-collapse-toggle"
                >
                  <PanelTopClose size={15} />
                  <span>Hide toolbar</span>
                </button>
              </div>
            )}
          </div>
        </div>
        );
        }}
        </Movable>
        )}

        <div ref={canvasWrapperRef} className="flex-1 relative min-h-0"
          onPointerDownCapture={onViewerPointerDown}
          onPointerUpCapture={onViewerPointerUp}
          onContextMenu={openViewerMenu}>
          {startBase && (
            <NiivueViewer
              ref={viewerRef}
              baseVolume={startBase}
              sliceType={sliceType}
              activeOrientation={activeOrientation}
              onReady={() => { setViewerReady(true); refreshBaseOverlayMeta(); }}
              onError={() => setBaseLoadFailed(true)}
              onLocationChange={handleLocationChange}
              onDoubleClickSlice={handleDoubleClickSlice}
              onClipRotateDelta={handleClipRotateDelta}
              onWindowDrag={handleWindowDrag}
              onFrameChange={handleFrameChange}
              clipEnabled={clipEnabled}
              tractRender={tractRender}
              drawToolLabel={activeTool === "brush" ? `${brushMode} Brush/Erase` : ""}
              whiteBackground={whiteBackground}
            />
          )}
          <WindowDragHud ref={windowHudRef} />
          {/* Idle-drawing QC warning (useLesionQcIdle): persistent, just under
              the viewer's DRAW MODE badge, until the drawing changes or paint
              mode turns off — no close button by design. Orange = warning,
              whatever the top flag's severity. */}
          {/* Stacked under the DRAW MODE badge: the idle warning or the live
              check, then the live lesion stats. */}
          <div className="pointer-events-none absolute top-10 left-2 z-30 flex max-w-[min(26rem,calc(100%-1rem))] flex-col items-start gap-1 [&>*]:pointer-events-auto">
          {qcIdleWarning && (
            <div
              className="flex items-start gap-2 border border-warn/70 bg-black/80 px-2.5 py-2 text-[11px] text-warn shadow rounded-lg"
              role="status"
              data-testid="lesion-qc-idle-warning"
            >
              <AlertTriangle size={14} className="mt-px shrink-0 text-warn" />
              <div className="min-w-0 space-y-0.5">
                <div className="font-medium text-warn">
                  {qcIdleWarning.flags.some((f) => f.severity !== "info") ? "Possible issues with this drawing" : "Note on this drawing"}
                  {qcIdleWarning.flags.length > 1 && <span className="text-warn/70"> · {qcIdleWarning.flags.length} findings</span>}
                </div>
                <div className="text-warn/90">{qcIdleWarning.flags[0].message}</div>
              </div>
              <button
                onClick={() => setQcIdleDetails(qcIdleWarning)}
                className="shrink-0 border border-warn/60 px-1.5 py-0.5 cap text-warn hover:bg-warn/20"
                data-testid="lesion-qc-idle-details"
              >
                Details
              </button>
            </div>
          )}
          {/* Live check while drawing (lqtpy 0.8.0+, useLesionQcIdle's `live`):
              always on show under the DRAW MODE badge, clean or not; it changes
              shortly after each stroke. Click for the details. */}
          {qcLive && (
            <button
              onClick={() => setQcIdleDetails(qcLive)}
              className={`flex items-center gap-1.5 border bg-black/75 px-2 py-1 text-[11px] rounded-md ${
                qcLive.needsAttention ? "border-warn/70 text-warn" : "border-ok/60 text-ok"}`}
              title="LQTpy checks the drawing after each stroke. Click for the details."
              data-testid="lesion-qc-live"
            >
              <span className={`h-1.5 w-1.5 rounded-full ${qcLive.needsAttention ? "bg-warn" : "bg-ok"}`} />
              {qcLive.verdict ? `Quality: ${qcLive.verdict}` : qcLive.needsAttention ? "Possible issues" : "Quality: no issues"}
              {qcLive.flags.length > 0 && <span className="opacity-70">· {qcLive.flags.length} note{qcLive.flags.length === 1 ? "" : "s"}</span>}
            </button>
          )}
          {/* Live lesion stats (Preferences ▸ Drawing, lib/drawingStats.js). */}
          {drawStats && (
            <div className="flex items-center gap-2 border border-border bg-black/75 px-2 py-1 font-mono text-[11px] text-muted-foreground rounded-md"
              title={multiView
                ? "The drawing: its volume and its side; each view shows how many of its slices the drawing spans. Preferences ▸ Drawing turns this off."
                : "The drawing: its volume, how many sagittal, coronal and axial slices it spans, and its side. Preferences ▸ Drawing turns this off."}
              data-testid="lesion-live-stats">
              <span className="text-foreground">{drawStats.volumeCm3.toLocaleString(undefined, { maximumFractionDigits: drawStats.volumeCm3 < 10 ? 2 : 1 })} cm³</span>
              {!multiView && (
                <span data-testid="lesion-live-slices">slices: sag {drawStats.slices.sagittal} · cor {drawStats.slices.coronal} · ax {drawStats.slices.axial}</span>
              )}
              {lesionQcMni && <span>{drawStats.side === "both" ? "both sides" : drawStats.side}</span>}
            </div>
          )}
          </div>
          <FixPreviewBar viewerRef={viewerRef} />
          {drawStats && multiView && (
            <DrawSliceCounts wrapperRef={canvasWrapperRef} viewerRef={viewerRef} mm={crosshairMM} slices={drawStats.slices} />
          )}
          {!focusMode && readoutMode === "beside" && (
            <BesideReadout wrapperRef={canvasWrapperRef} viewerRef={viewerRef} activeOrientation={activeOrientation}
              mm={crosshairMM} vox={crosshairVox} values={crosshairValues} labels={crosshairLabels} />
          )}
          {!focusMode && readoutMode === "chip" && (
            <Movable kind="readout" title="Readout">
              {({ grip, floating, docked, dragProps, home }) => {
                const stacked = !!docked;
                const info = <CrosshairInfo bare={floating || !!docked} stacked={stacked} mm={crosshairMM} vox={crosshairVox} values={crosshairValues} labels={crosshairLabels} />;
                if (floating) return info;
                // Docked: only the numbers; the grip shows on hover (owner, 10 Nov:
                // "too much chrome").
                if (docked) {
                  return (
                    <div className={`group/ro relative overflow-hidden ${dragProps ? "cursor-grab" : ""}`} data-testid="readout-docked"
                      title={dragProps ? "Drag to move the readout; double-click to put it back" : undefined} {...dragProps}>
                      {info}
                      {grip && (
                        <div className="absolute right-1 top-1 flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/ro:opacity-100">
                          {home}{grip}
                        </div>
                      )}
                    </div>
                  );
                }
                return (
                  <div className="pointer-events-none absolute bottom-2 left-2 z-20 max-w-[calc(100%-1rem)]" data-testid="readout-chip">
                    {info}
                    {grip && <div className="pointer-events-auto absolute -right-2 -top-2">{grip}</div>}
                  </div>
                );
              }}
            </Movable>
          )}
          <ColorBarStack entries={colorBarEntries} />
          <FrameStepper frame={frameInfo.frame} nFrames={frameInfo.nFrames} onStepFrame={stepFrame} onSetFrame={setFrame} timeseriesData={timeseriesData} />
          {viewerReady && baseLabel === NO_BASE.name && (
            noTemplateMinimised ? (
              <button
                type="button"
                onClick={() => setNoTemplateMinimised(false)}
                className="absolute left-3 top-3 z-10 inline-flex items-center gap-1.5 border border-border bg-panel px-2.5 py-1 text-[12px] text-foreground hover:bg-panel-hover transition-colors"
                title="Show what to do"
                data-testid="viewer-no-template-pill"
              >
                <AlertTriangle size={11} className="text-warn" /> No template
              </button>
            ) : (
            <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none" data-testid="viewer-no-template">
              <div className="relative pointer-events-auto max-w-xs border border-border bg-panel px-4 py-3 space-y-2 text-center rounded-lg">
                <button
                  type="button"
                  onClick={() => setNoTemplateMinimised(true)}
                  className="absolute right-1.5 top-1.5 p-1 text-muted-foreground hover:text-foreground transition-colors"
                  aria-label="Minimise"
                  title="Minimise"
                  data-testid="viewer-no-template-minimise"
                >
                  <Minus size={12} />
                </button>
                <div className="text-[13px] font-medium text-foreground">No template installed</div>
                <div className="text-[12px] text-muted-foreground leading-snug">
                  Load a scan from Base volume, or reinstall the MNI152 template.
                </div>
                <button
                  type="button"
                  onClick={() => openAtlasManager("mni152-template")}
                  className="inline-flex items-center justify-center px-2.5 py-1 text-[12px] border border-border text-foreground hover:bg-panel-hover transition-colors"
                  data-testid="viewer-open-atlas-manager"
                >
                  Open the atlas manager
                </button>
              </div>
            </div>
            )
          )}
          {loadBarVisible && (
            // Covers the gap SplashScreen doesn't: a base-volume swap (e.g.
            // a large 4D file) AFTER the window's initial load, where
            // nothing else signals "still working". See loadBarPct's effect
            // above for why this is a simulated, not measured, percentage.
            <div
              className="absolute inset-0 z-20 flex items-center justify-center bg-black/40 pointer-events-none"
              data-testid="base-loading-overlay"
            >
              <div className="flex flex-col items-center gap-2 bg-black/70 border border-white/15 rounded-lg px-4 py-3 w-56">
                <span className="text-[12px] text-[#F3EFE8]">Loading volume…</span>
                <div className="h-1 w-full bg-white/15 overflow-hidden rounded-full">
                  <div
                    className="h-full bg-[#F3EFE8] transition-[width] ease-out"
                    style={{ width: `${loadBarPct}%`, transitionDuration: loadBarPct >= 100 ? "150ms" : "300ms" }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {!focusMode && (
          <div data-testid="bottom-controls">
            {/* Mosaic strip controls: orientation, slices per row, rows. The gap has no
                buttons — Shift+scroll over the strip changes it (see handleWheel). */}
            {sliceType === "mosaic" && !asymmetric && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-panel px-3.5 py-1.5 font-mono text-[11.5px] text-muted-foreground" data-testid="mosaic-controls">
                <div className="seg font-sans">
                  {[["A", "Axial"], ["C", "Coronal"], ["S", "Sagittal"]].map(([id, label]) => (
                    <button
                      key={id}
                      onClick={() => setMosaicAxis(id)}
                      aria-pressed={mosaicAxis === id}
                      title={`${label} slices`}
                      data-testid={`mosaic-axis-${id}`}
                    >
                      {label.slice(0, 3)}
                    </button>
                  ))}
                </div>
                <MosaicStepper label="slices" noun="slices per row" value={mosaicCount} onChange={setMosaicCount}
                  min={MOSAIC_COUNT_MIN} max={MOSAIC_COUNT_MAX} testId="mosaic-count" />
                <MosaicStepper label="rows" noun="rows" value={mosaicRows} onChange={setMosaicRows}
                  min={MOSAIC_ROWS_MIN} max={MOSAIC_ROWS_MAX} testId="mosaic-rows" />
                <div><span className="text-subtle">gap</span>{" "}<span className="text-foreground tabular-nums" data-testid="mosaic-gap">{mosaicGap} mm</span></div>
                <span className="font-sans text-subtle">Scroll: move · Shift+scroll: gap</span>
              </div>
            )}
          </div>
        )}
      </main>
      <DockLane side="bottom" />
      </div>
      <DockLane side="right" />
      </div>
      } />

      {/* The inspector: the open layers' settings (lib/inspector.js). */}
      {inspectorOn && inspectedLive.length > 0 && (
        <Movable kind="inspector" title="Layer settings" size={{ w: 320, h: 520 }}>
          {({ grip, floating, docked, home }) => (
            <aside aria-label="Layer settings"
              className={`group/insp ${floating || docked ? "flex h-full min-h-0 w-full flex-col"
                : "flex w-[320px] flex-shrink-0 flex-col border-l border-border bg-panel"}`}
              data-home={floating || docked ? undefined : ""}
              data-testid="inspector">
              {!floating && (
                <div className="flex h-11 flex-shrink-0 items-center gap-1 border-b border-border pl-3.5 pr-2">
                  <span className="cap text-subtle">Layer settings</span>
                  <span className="min-w-0 flex-1 truncate pl-1.5 text-[11.5px] text-subtle" title={inspectorSummary(inspectedLive)}
                    data-testid="inspector-summary">{inspectorSummary(inspectedLive)}</span>
                  <button type="button" className="icon-btn h-7 w-7 flex-shrink-0"
                    onClick={() => setInspectorFold((f) => ({ open: !f.open, n: f.n + 1 }))}
                    title={inspectorFold.open ? "Fold every card" : "Unfold every card"} aria-label={inspectorFold.open ? "Fold every card" : "Unfold every card"}
                    data-testid="inspector-fold-all">
                    {inspectorFold.open ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                  </button>
                  {home && <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/insp:opacity-100">{home}</span>}
                  {grip}
                  <button type="button" className="icon-btn h-7 w-7 flex-shrink-0" onClick={() => setInspected([])}
                    aria-label="Close every card" title="Close every card" data-testid="inspector-close"><X size={15} /></button>
                </div>
              )}
              <div className="inspector-body min-h-0 flex-1 space-y-2 overflow-y-auto p-2.5 thin-scroll">
                {inspectedLive.map(({ id }) => (
                  <div key={id} ref={inspectorSlotRef(id)}
                    className={`inspector-slot ${inspectorDnd.draggingId === id ? "opacity-50" : ""} ${
                      inspectorDnd.overId === id && inspectorDnd.draggingId !== id ? "rounded-lg shadow-[0_-2px_0_0_hsl(var(--crema))]" : ""}`}
                    data-testid={`inspector-slot-${id}`} />
                ))}
              </div>
            </aside>
          )}
        </Movable>
      )}

      {/* Module store overlay. Renders nothing until opened — from the sidebar
          header button or from a ModuleGate install prompt (both go through
          ModuleProvider's openStore). */}
      <ModuleStore />

      {/* Atlas manager overlay — installed list, 1-click catalog and the
          import wizard. Renders nothing until opened (AtlasProvider's
          openManager), from the Atlases section header or its empty state. */}
      <AtlasManager onChanged={refreshAtlases} />
      <PreferencesDialog open={showPreferences} onOpenChange={setShowPreferences}
        now={{ radiological, setRadiological, whiteBackground, setWhiteBackground }} />
      <FirstRun />
      {/* Not over the home page (owner, inbox 25 Nov). */}
      <CommandPalette open={showPalette && !homeShowing} onClose={() => setShowPalette(false)} commands={paletteCommands} />

      {/* Keyboard shortcuts help overlay */}
      <ScreenshotOptionsDialog open={showShotOptions} onClose={() => setShowShotOptions(false)} onTake={takeScreenshotWith} />
      {showShortcuts && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60"
          onClick={() => setShowShortcuts(false)}
          data-testid="shortcuts-help"
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
        >
          <div
            className="modal-panel w-[380px] max-w-[90vw] rounded-xl border border-edge bg-panel p-6 shadow-elev-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                <Keyboard size={14} className="text-muted-foreground" /> Keyboard shortcuts
              </div>
              <button onClick={() => setShowShortcuts(false)} className="icon-btn" aria-label="Close" title="Close (Esc)" data-testid="shortcuts-help-close">
                <X size={14} />
              </button>
            </div>
            <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12px]">
              {[
                ["↑ / ↓ · PgUp / PgDn", "Previous / next slice"],
                ["Ctrl + scroll", "Zoom the 2D views"],
                ["+ / −", "Zoom in / out"],
                ["[ / ]", "Cycle slice layout"],
                ["1 / 2 / 3", "Axial / Coronal / Sagittal view"],
                ["0", "Reset zoom / pan"],
                ["C", "Toggle crosshair"],
                ["W", "Cycle drag mode (window/zoom/pan)"],
                ["F", "Focus mode"],
                ["S", "Screenshot"],
                ["Shift + S", "Screenshot with options"],
                ["D", "Toggle drawing mode"],
                ["I", "Interpolate last 2 slices"],
                ["Shift + I", "Interpolate all drawn slices"],
                ["← / →", "Previous / next frame (4D)"],
                [window.mrlatte?.platform === "darwin" ? "⌘ + K" : "Ctrl + K", "Command palette"],
                ["?", "This help"],
              ].map(([k, d]) => (
                <React.Fragment key={k}>
                  <kbd className="font-mono text-[11px] text-foreground bg-panel-hover border border-border px-1.5 py-0.5 self-start whitespace-nowrap">{k}</kbd>
                  <span className="text-muted-foreground self-center">{d}</span>
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Idle-drawing QC warning's "Details" button (useLesionQcIdle) — read-only,
          just shows what QC found; never gates Save/Download itself. */}
      {qcIdleDetails && (
        <LesionQcDialog
          open
          readOnly
          flags={qcIdleDetails.flags}
          verdict={qcIdleDetails.verdict}
          engineVersion={qcIdleDetails.provenance?.version}
          onCancel={() => setQcIdleDetails(null)}
          onGoTo={(mm, plane) => {
            setQcIdleDetails(null);
            viewerRef.current?.setCrosshairMM?.(mm[0], mm[1], mm[2], plane);
          }}
          onPreviewFix={fixPlanOk ? (finding) => {
            setQcIdleDetails(null);
            previewFindingFix({ viewerRef, finding, mni: lesionQcMni });
          } : undefined}
          onFix={async (finding) => {
            const { lesionId } = qcIdleDetails;
            setQcIdleDetails(null);
            try {
              const n = await applyQcFix({ viewerRef, lesionId, findingId: finding.id });
              if (!n) { toast.info("Nothing left to remove", { description: "The drawing has already changed there." }); return; }
              toast.success(`Removed ${n.toLocaleString()} voxel${n === 1 ? "" : "s"}`, {
                ...undoToastOptions(),
                description: finding.label || finding.id,
                action: { label: "Undo", onClick: () => viewerRef.current?.drawUndo?.() },
              });
            } catch (e) {
              toast.error("Couldn't fix this automatically", { description: e?.message });
            }
          }}
        />
      )}
      <NiftiHeaderDialog target={headerTarget} onClose={() => setHeaderTarget(null)} />
      {/* Clear all (toolbar bin, Edit menu): confirmed first, then undoable
          (confirmClearAll). Cancel has the focus, so Enter never clears. */}
      <Dialog open={clearAllOpen} onOpenChange={setClearAllOpen}>
        <DialogContent
          className="max-w-sm"
          onOpenAutoFocus={(e) => { e.preventDefault(); clearCancelRef.current?.focus(); }}
          data-testid="clear-all-dialog"
        >
          <DialogHeader>
            <DialogTitle>Clear all overlays, atlases and tracts?</DialogTitle>
            <DialogDescription>
              You can undo this right after.{tractLayers.length > 0 && " Loaded tracts can't be brought back."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <button ref={clearCancelRef} onClick={() => setClearAllOpen(false)} className="btn" data-testid="clear-all-cancel">
              Cancel
            </button>
            <button onClick={confirmClearAll} className="btn !text-destructive" data-testid="clear-all-confirm">
              Clear
            </button>
          </div>
        </DialogContent>
      </Dialog>
      <SaveWorkspaceDialog
        open={saveDialogOpen}
        onClose={() => setSaveDialogOpen(false)}
        onChoose={saveWorkspaceAs}
        canLink={!!window.mrlatte?.isDesktop}
        alwaysEmbedded={saveDialogInfo.alwaysEmbedded}
        embedBytes={saveDialogInfo.embedBytes}
      />
      </div>
    </div>
    <DockTestPanels />
    </DockProvider>
    </ColorLockContext.Provider>
    </TransformPivotContext.Provider>
  );
}

// UserLayerList moved to components/UserLayerList.jsx (shared by the Lesion
// Masks, Activation Maps, and Atlases sidebar sections).

function typeLabel(t) {
  return { lesion: "Lesion", roi: "ROI", activation: "Activation", atlas: "Atlas" }[t] || "Layer";
}

// Display name for an atlas id, from the registry. The four-entry hardcoded
// map this replaces named a fraction of the installed atlases and could never
// know about one the user installed or imported.
function shortAtlas(name, resolve) {
  return resolve?.(name)?.short || name;
}

function shortLayerName(name) {
  if (!name) return "";
  const map = {
    mni152: "MNI152",
    wang2015_maxprob: "Wang",
    benson_polar_angle: "PolarAng",
    benson_eccentricity: "Eccen",
    benson_visual_areas: "VArea",
  };
  if (map[name]) return map[name];
  // Atlas ids are resolved by the caller-facing shortAtlas(); here we only
  // handle the fixed non-atlas layers plus user layers.
  // User-uploaded layers carry IDs like "user-1234567890". Trim ids.
  if (name.startsWith("user-")) return "User";
  return name.length > 12 ? name.slice(0, 12) + "…" : name;
}
