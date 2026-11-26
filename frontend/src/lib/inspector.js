import { createContext } from "react";
import { Activity, Aperture, Brain, Layers, Map as MapIcon, Spline, Target } from "lucide-react";

// The inspector panel (Preferences ▸ Sidebar, on by default; owner, 5 Nov).
// With it on, the sidebar shows one line per layer and a layer's full card
// opens in the panel on the right. Several at once (owner, feel test 25 Nov):
// clicking another layer adds it rather than replacing the first, each card
// has its own ×, the cards can be dragged into any order and folded together.
//
// Dashboard provides { enabled, isOpen(id), toggle(id, kind), open(id, kind),
// close(id), slotFor(id), foldAll }: `slotFor` is the element in the panel a
// card is portalled into, `foldAll` { open, n } folds or unfolds every card
// when `n` changes. Null outside a provider = the inline cards as before.
export const InspectorContext = createContext(null);

// What each kind of layer is, at a glance: an icon on its card, its name on hover.
export const LAYER_KINDS = {
  base: { label: "Base volume", plural: "base", icon: Brain },
  lesion: { label: "Lesion mask", plural: "lesions", icon: Target },
  roi: { label: "ROI", plural: "ROIs", icon: Target },
  activation: { label: "Activation map", plural: "activation maps", icon: Activity },
  atlas: { label: "Atlas", plural: "atlases", icon: MapIcon },
  retinotopy: { label: "Retinotopy map", plural: "retinotopy maps", icon: Aperture },
  tract: { label: "Tract", plural: "tracts", icon: Spline },
  layer: { label: "Layer", plural: "other layers", icon: Layers },
};
export const kindInfo = (kind) => LAYER_KINDS[kind] || LAYER_KINDS.layer;

/** "3 open · 2 lesions · 1 tract": what the panel holds, for its header. */
export function inspectorSummary(list) {
  const by = new Map();
  for (const { kind } of list) by.set(kindInfo(kind), (by.get(kindInfo(kind)) || 0) + 1);
  const parts = [...by].map(([info, n]) => `${n} ${n === 1 ? info.label.toLowerCase() : info.plural}`);
  return [`${list.length} open`, ...parts].join(" · ");
}
