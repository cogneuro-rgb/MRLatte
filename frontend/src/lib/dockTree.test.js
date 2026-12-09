import {
  cleanTree, dockPanels, emptyLayout, findPanel, fromSides, groupsIn, moveGroup, problems, removePanels, setCollapsed, setSizes,
  swapPanels, activate, equalize, moveFloat, placedKinds, viewerPath, nodeAt, layoutTree,
} from "./dockTree";

const A = "section-base";
const B = "section-lesion";
const C = "section-atlases";
const D = "section-tracts";
const E = "readout";
const ALL = [A, B, C, D, E, "section-report", "section-lnm", "inspector", "test-1", "test-2"];
const shape = (n) => (n.type === "viewer" ? "V" : n.type === "group" ? `[${n.panels.join(",")}]` : `${n.dir}(${n.children.map(shape).join(" ")})`);
const g = (t, k) => findPanel(t, k).group.id;

describe("the layout tree", () => {
  test("empty: just the viewer", () => {
    expect(shape(emptyLayout().root)).toBe("V");
    expect(problems(emptyLayout())).toEqual([]);
  });
  test("a drop beside the viewer splits it; the new group takes that side", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    expect(shape(t.root)).toBe(`row([${A}] V)`);
    t = dockPanels(t, [B], { viewer: true, zone: "bottom" });
    expect(shape(t.root)).toBe(`row([${A}] col(V [${B}]))`);
  });
  test("the middle of a group makes a tab; at an index", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "right" });
    t = dockPanels(t, [B], { group: g(t, A), zone: "center" });
    t = dockPanels(t, [C], { group: g(t, A), zone: "center", index: 0 });
    expect(shape(t.root)).toBe(`row(V [${C},${A},${B}])`);
    expect(findPanel(t, C).group.active).toBe(C);
  });
  test("splitting a group in the direction of its split adds a sibling (no nesting)", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "right" });
    t = dockPanels(t, [B], { group: g(t, A), zone: "right" });
    expect(shape(t.root)).toBe(`row(V [${A}] [${B}])`);
    t = dockPanels(t, [C], { group: g(t, B), zone: "top" });
    expect(shape(t.root)).toBe(`row(V [${A}] col([${C}] [${B}]))`);
  });
  test("the root's edges wrap everything: full height / full width", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "top" });
    t = dockPanels(t, [B], { root: "left" });
    expect(shape(t.root)).toBe(`row([${B}] col([${A}] V))`);
    t = dockPanels(t, [C], { root: "bottom" });
    expect(shape(t.root)).toBe(`col(row([${B}] col([${A}] V)) [${C}])`);
  });
  test("moving the last panel of a group removes it and its split", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    t = dockPanels(t, [B], { viewer: true, zone: "right" });
    t = dockPanels(t, [A], { group: g(t, B), zone: "center" });
    expect(shape(t.root)).toBe(`row(V [${B},${A}])`);
    t = removePanels(t, [B, A]);
    expect(shape(t.root)).toBe("V");
  });
  test("a group dropped onto itself is left as it is", () => {
    const t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    expect(dockPanels(t, [A], { group: g(t, A), zone: "right" })).toBe(t);
  });
  test("the viewer is never tabbed", () => {
    const t = emptyLayout();
    expect(dockPanels(t, [A], { viewer: true, zone: "center" })).toBe(t);
  });
  test("floats: a card, tabs into it, moved", () => {
    let t = dockPanels(emptyLayout(), [A], { float: { x: 10, y: 20, w: 300 } });
    expect(t.floats).toHaveLength(1);
    t = dockPanels(t, [B], { group: t.floats[0].id, zone: "center" });
    expect(t.floats[0].group.panels).toEqual([A, B]);
    t = moveFloat(t, t.floats[0].id, { x: 50, y: 60 });
    expect(t.floats[0]).toMatchObject({ x: 50, y: 60, w: 300 });
    t = dockPanels(t, [A, B], { viewer: true, zone: "left" });
    expect(t.floats).toEqual([]);
  });
  test("a whole group moves with its tab order, shown tab and collapsed", () => {
    let t = dockPanels(emptyLayout(), [A, B, C], { viewer: true, zone: "left" });
    t = activate(t, B);
    t = setCollapsed(t, g(t, A), true);
    t = moveGroup(t, g(t, A), { root: "right" });
    const grp = findPanel(t, A).group;
    expect(grp).toMatchObject({ panels: [A, B, C], active: B, collapsed: true });
    expect(shape(t.root)).toBe(`row(V [${A},${B},${C}])`);
  });
  test("swap: places exchange; one at home takes the other's place", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    t = dockPanels(t, [B], { viewer: true, zone: "right" });
    t = swapPanels(t, A, B);
    expect(shape(t.root)).toBe(`row([${B}] V [${A}])`);
    t = swapPanels(t, C, B);
    expect(shape(t.root)).toBe(`row([${C}] V [${A}])`);
    expect(findPanel(t, B)).toBeNull();
  });
  test("sizes: set, renormalised, equalised", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    t = setSizes(t, [], [1, 3]);
    expect(t.root.sizes).toEqual([0.25, 0.75]);
    t = equalize(t, []);
    expect(t.root.sizes).toEqual([0.5, 0.5]);
  });
  test("cleanTree: unknown kinds, doubles, empty groups, one-child splits and extra viewers go", () => {
    const t = cleanTree({
      v: 2, toolbar: "left",
      root: { type: "split", dir: "row", sizes: [1, 1, 1], children: [
        { type: "group", panels: ["nope", A] },
        { type: "split", dir: "row", sizes: [1], children: [{ type: "viewer" }] },
        { type: "split", dir: "col", sizes: [1, 1], children: [{ type: "group", panels: [A] }, { type: "viewer" }] },
      ] },
      floats: [{ x: 1, y: 2, group: { type: "group", panels: [] } }],
    });
    expect(shape(t.root)).toBe(`row([${A}] V)`);
    expect(t.floats).toEqual([]);
    expect(t.toolbar).toBe("left");
    expect(problems(t)).toEqual([]);
  });
  test("a tree without a viewer gets one back", () => {
    const t = cleanTree({ v: 2, root: { type: "group", panels: [A] }, floats: [] });
    expect(viewerPath(t)).not.toBeNull();
    expect(problems(t)).toEqual([]);
  });
});

describe("from the side-based layouts (before 27 Nov)", () => {
  test("outer sides wrap, inner ones hug the viewer; tabs lanes are one group; stacks a column", () => {
    const t = fromSides({
      [A]: { dock: "left", lane: 0, order: 0 },
      [B]: { dock: "innerRight", lane: 0, order: 0, form: "tabs" }, [C]: { dock: "innerRight", lane: 0, order: 1, form: "tabs" },
      [D]: { dock: "bottom", lane: 0, order: 0 }, "section-report": { dock: "bottom", lane: 0, order: 1 },
      "section-lnm": { dock: "outerTop", lane: 0, order: 0, form: "icons" },
      _docks: { left: 280 },
    });
    expect(shape(t.root)).toBe(`col([section-lnm] row([${A}] col(row(V [${B},${C}]) row([${D}] [section-report]))))`);
    expect(groupsIn(t).find((x) => x.group.panels.includes("section-lnm")).group.collapsed).toBe(true);
    expect(problems(t)).toEqual([]);
  });
  test("floats and floating groups carry over", () => {
    const t = fromSides({
      [A]: { dock: "float", x: 5, y: 6, w: 300 },
      [B]: { dock: "group", group: "g1", order: 0 }, [C]: { dock: "group", group: "g1", order: 1 },
      _groups: { g1: { x: 40, y: 50 } },
    });
    expect(t.floats.map((f) => f.group.panels)).toEqual([[A], [B, C]]);
  });
  test("an empty or missing layout is just the viewer; a tree passes through", () => {
    expect(shape(fromSides(null).root)).toBe("V");
    expect(shape(fromSides({}).root)).toBe("V");
    const t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    expect(fromSides(t)).toEqual(t);
  });
});

describe("the layout tree under stress (fuzz)", () => {
  const rng = (seed) => {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  };
  test("5,000 random operation sequences keep every invariant", () => {
    for (let seed = 1; seed <= 5000; seed++) {
      const r = rng(seed);
      const pick = (a) => a[Math.floor(r() * a.length)];
      let t = emptyLayout();
      for (let step = 0; step < 14; step++) {
        const ks = [pick(ALL)];
        if (r() < 0.2) ks.push(pick(ALL));
        const groups = groupsIn(t);
        const roll = r();
        const zone = pick(["center", "left", "right", "top", "bottom"]);
        if (roll < 0.3 && groups.length) t = dockPanels(t, ks, { group: pick(groups).group.id, zone, index: Math.floor(r() * 4) });
        else if (roll < 0.45) t = dockPanels(t, ks, { viewer: true, zone });
        else if (roll < 0.55) t = dockPanels(t, ks, { root: pick(["left", "right", "top", "bottom"]) });
        else if (roll < 0.62) t = dockPanels(t, ks, { float: { x: 10, y: 10, w: 200 } });
        else if (roll < 0.7 && groups.length) t = moveGroup(t, pick(groups).group.id, r() < 0.5 ? { root: pick(["left", "top"]) } : { viewer: true, zone: pick(["left", "bottom"]) });
        else if (roll < 0.78) t = removePanels(t, ks);
        else if (roll < 0.84) t = swapPanels(t, pick(ALL), pick(ALL));
        else if (roll < 0.9 && groups.length) t = setCollapsed(t, pick(groups).group.id, r() < 0.5);
        else if (t.root.type === "split") t = setSizes(t, [], t.root.children.map(() => 0.1 + r()));
        const bad = problems(t);
        if (bad.length) throw new Error(`seed ${seed} step ${step}: ${bad.join("; ")}`);
      }
      // Stored and read back: the same.
      expect(cleanTree(JSON.parse(JSON.stringify(t)))).toEqual(t);
      // Nothing placed twice, and nothing lost that wasn't put back.
      const ks = placedKinds(t);
      expect(new Set(ks).size).toBe(ks.length);
      if (viewerPath(t).length) expect(nodeAt(t, viewerPath(t)).type).toBe("viewer");
    }
  });
});

describe("the layout in pixels", () => {
  const rng = (seed) => {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  };
  const overlap = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0;
  test("one tile fills the space; a split shares it by its sizes, sash between", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    t = setSizes(t, [], [1, 3]);
    const { tiles, sashes } = layoutTree(t.root, 1006, 800);
    expect(tiles.map((x) => [x.id === "viewer" ? "V" : "A", x.x, x.w])).toEqual([["A", 0, 250], ["V", 256, 750]]);
    expect(sashes).toHaveLength(1);
    expect(tiles[0].body).toEqual({ x: 0, y: 30, w: 250, h: 770 });
  });
  test("a tile under its floor gets the floor; the viewer keeps its floor when space is short", () => {
    let t = dockPanels(emptyLayout(), [A], { viewer: true, zone: "left" });
    t = setSizes(t, [], [0.02, 0.98]);
    expect(layoutTree(t.root, 1000, 800).tiles[0].w).toBe(150);
    t = dockPanels(t, [B], { viewer: true, zone: "right" });
    t = dockPanels(t, [C], { viewer: true, zone: "right" });
    const tiles = layoutTree(t.root, 500, 600).tiles;
    expect(tiles.find((x) => x.id === "viewer").w).toBe(320);
  });
  test("5,000 random layouts at random sizes, tiny included: exact fill, no overlaps, nothing outside", () => {
    for (let seed = 1; seed <= 5000; seed++) {
      const r = rng(seed);
      const pick = (a) => a[Math.floor(r() * a.length)];
      let t = emptyLayout();
      for (let i = 0; i < 4 + Math.floor(r() * 12); i++) {
        const gs = groupsIn(t).filter((g) => !g.float);
        const roll = r();
        if (roll < 0.4 && gs.length) t = dockPanels(t, [pick(ALL)], { group: pick(gs).group.id, zone: pick(["left", "right", "top", "bottom", "center"]) });
        else if (roll < 0.7) t = dockPanels(t, [pick(ALL)], { viewer: true, zone: pick(["left", "right", "top", "bottom"]) });
        else if (roll < 0.85) t = dockPanels(t, [pick(ALL)], { root: pick(["left", "right", "top", "bottom"]) });
        else if (gs.length) t = setCollapsed(t, pick(gs).group.id, true);
        if (t.root.type === "split" && r() < 0.3) t = setSizes(t, [], t.root.children.map(() => 0.01 + r()));
      }
      const W = Math.round(60 + r() * 2500);
      const H = Math.round(60 + r() * 1400);
      const { tiles, sashes } = layoutTree(t.root, W, H);
      const where = `seed ${seed} (${W}×${H})`;
      const boxes = [...tiles, ...sashes];
      for (const b of boxes) {
        const inside = b.x >= 0 && b.y >= 0 && b.x + b.w <= W && b.y + b.h <= H && b.w >= 0 && b.h >= 0;
        if (!inside) throw new Error(`${where}: a box outside ${JSON.stringify(b)}`);
      }
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        if (overlap(boxes[i], boxes[j])) throw new Error(`${where}: overlap ${JSON.stringify(boxes[i])} ${JSON.stringify(boxes[j])}`);
      }
      const area = boxes.reduce((a, b) => a + b.w * b.h, 0);
      if (area !== W * H) throw new Error(`${where}: filled ${area} of ${W * H}`);
    }
  });
});
