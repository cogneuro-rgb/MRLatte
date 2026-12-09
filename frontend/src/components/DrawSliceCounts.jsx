import React, { useEffect, useState } from "react";
import { tilesAt } from "@/lib/viewer/effects";

// How many slices the drawing spans, on each 2D view of a multi-view layout
// (Multiplanar + 3D, asymmetric): the count for that view's own plane, in the
// view's top-right corner (owner, feel test 25 Nov). Single-view layouts show
// all three planes in the stats chip instead. `slices` is drawingStats().slices.
const PLANE = ["axial", "coronal", "sagittal"]; // NiiVue's axCorSag order

export const DrawSliceCounts = ({ wrapperRef, viewerRef, mm, slices }) => {
  const [tiles, setTiles] = useState([]);
  const [tick, setTick] = useState(0);

  // The views move when the viewer is resized.
  useEffect(() => {
    const wrap = wrapperRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => setTick((n) => n + 1));
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [wrapperRef]);

  useEffect(() => {
    const nv = viewerRef.current?.getNiivue?.();
    const canvas = wrapperRef.current?.querySelector("canvas");
    if (!nv || !mm || !canvas) { setTiles([]); return; }
    const ox = canvas.offsetLeft, oy = canvas.offsetTop;
    setTiles(tilesAt(nv, mm).filter((t) => t.rect)
      .map((t) => ({ orient: t.orient, right: ox + t.rect[0] + t.rect[2], top: oy + t.rect[1] })));
  }, [mm, slices, tick, viewerRef, wrapperRef]);

  return tiles.map((t) => {
    const plane = PLANE[t.orient];
    const n = slices?.[plane];
    if (n == null) return null;
    return (
      <div key={t.orient}
        className="pointer-events-none absolute z-20 -translate-x-full rounded-md border border-border bg-black/75 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
        style={{ left: t.right - 6, top: t.top + 6 }}
        title={`The drawing spans ${n} ${plane} slice${n === 1 ? "" : "s"}`}
        data-testid={`draw-slices-${plane}`}>
        {n} {plane} slice{n === 1 ? "" : "s"}
      </div>
    );
  });
};

export default DrawSliceCounts;
