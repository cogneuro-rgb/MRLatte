import { useEffect } from "react";

// Single global keydown listener that dispatches to a caller-supplied handler
// map keyed by a normalized key string. Ignores events originating from text
// inputs / textareas / contentEditable so typing in a coordinate field or a
// layer name never triggers a shortcut (mirrors DrawingPanel's undo/redo guard).
//
// `handlers` is a map of `key -> () => void`. Keys are matched
// case-insensitively against `event.key`; a few aliases are normalized
// (arrows, +/-, ?). Modifier combos aren't handled here: Ctrl+scroll zoom is
// on the wheel handler, and Ctrl+K / Ctrl+Z have their own key listeners.
//
// `captureKeys` (default []) opt in a subset of `handlers`' keys to a
// SEPARATE capture-phase listener that also stops propagation. Needed for
// ArrowLeft/ArrowRight (4D frame stepping): niivue's own canvas keydown
// listener already handles those internally when the canvas has focus, and
// since window-capture runs before that listener, claiming them there is the
// only way to guarantee a single step per keypress instead of a double-step
// (this listener's step plus niivue's own). Every other key stays on the
// plain bubble-phase listener below, which must NOT stop propagation — niivue's
// own H/J/K/L crosshair keys and M drag-mode key rely on it running last.
/** Is the user typing in this element (a field or contentEditable)? Then a
 *  key is text, not a shortcut. Shared by every keyboard handler in the app. */
export function isTypingTarget(t) {
  const tag = t?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || !!t?.isContentEditable;
}

export function useKeyboardShortcuts(handlers, { enabled = true, captureKeys = [] } = {}) {
  useEffect(() => {
    if (!enabled) return;
    // A focused ARIA separator (e.g. the sidebar's drag handle) owns its own
    // arrow-key handling per the APG separator pattern — let its onKeyDown
    // run instead of stealing ArrowLeft/ArrowRight for frame-stepping. So does
    // a slider's knob or its readout's steppers: their arrows step the value,
    // and must not move the slice as well (feel test).
    const ownsArrowKeys = (t) => !!t?.closest?.('[role="separator"], [role="slider"], [role="spinbutton"], .num-edit');

    const onKey = (e) => {
      if (isTypingTarget(e.target) || ownsArrowKeys(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return; // reserve modifiers

      let key = e.key;
      // Normalize a handful of keys to stable names.
      if (key === "=" || key === "+") key = "+";
      if (key === "_" ) key = "-";
      const fn = handlers[key] || handlers[key?.toLowerCase?.()];
      if (fn) {
        e.preventDefault();
        fn(e);
      }
    };
    window.addEventListener("keydown", onKey);

    let onCaptureKey = null;
    if (captureKeys.length) {
      const claimed = new Set(captureKeys);
      onCaptureKey = (e) => {
        if (!claimed.has(e.key)) return;
        if (isTypingTarget(e.target) || ownsArrowKeys(e.target)) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const fn = handlers[e.key] || handlers[e.key?.toLowerCase?.()];
        if (fn) {
          e.preventDefault();
          e.stopPropagation();
          fn(e);
        }
      };
      window.addEventListener("keydown", onCaptureKey, true);
    }

    return () => {
      window.removeEventListener("keydown", onKey);
      if (onCaptureKey) window.removeEventListener("keydown", onCaptureKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handlers, enabled, captureKeys.join(",")]);
}
