import { useLayoutEffect, useRef } from "react";
import { effectsOn } from "@/lib/viewer/effects";

// Children of `ref` that move because `key` changed glide from where they were
// to where they are now, instead of jumping (FLIP: First, Last, Invert, Play).
// For the sidebar's sections when their order changes in Preferences (owner,
// feel test 25 Nov: smooth in the dialog, a jump in the sidebar behind it).
// Children are told apart by their data-testid. Off when visual effects are.
//
// Positions are read only when `key` changes: "before" during that render,
// while the DOM still shows the old order, "after" once React has committed.
const MS = 220;

const tops = (box) => new Map([...box.children]
  .filter((el) => el.dataset?.testid)
  .map((el) => [el.dataset.testid, el.getBoundingClientRect().top]));

export function useFlipReorder(ref, key) {
  const lastKey = useRef(key);
  const before = useRef(null);
  if (lastKey.current !== key && ref.current && !before.current) before.current = tops(ref.current);
  useLayoutEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    const was = before.current;
    before.current = null;
    const box = ref.current;
    if (!was || !box || !effectsOn()) return;
    for (const el of box.children) {
      const id = el.dataset?.testid;
      if (!id || !was.has(id)) continue;
      const dy = was.get(id) - el.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      el.animate?.([{ transform: `translateY(${dy}px)` }, { transform: "none" }],
        { duration: MS, easing: "cubic-bezier(0.2, 0, 0, 1)" });
    }
  }, [ref, key]);
}
