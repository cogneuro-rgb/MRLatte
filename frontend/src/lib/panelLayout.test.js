import { clampFloat, isTestKind, moveBefore, sectionDropTarget, snapMove, snapResize } from "./panelLayout";

const rect = { left: 300, top: 40, right: 1100, bottom: 800 };

describe("snapping", () => {
  const win = { left: 0, top: 40, right: 1200, bottom: 800 };
  const other = { left: 500, top: 100, right: 800, bottom: 300 };
  test("a card catches the window edge and another card's edge", () => {
    const r = snapMove({ x: 6, y: 305, w: 200, h: 100 }, [win, other]);
    expect(r.x).toBe(0);
    expect(r.y).toBe(300); // stacked under the other card
    expect(r.guides).toEqual({ x: 0, y: 300 });
  });
  test("its right edge catches another card's left edge", () => {
    expect(snapMove({ x: 296, y: 150, w: 200, h: 100 }, [other]).x).toBe(300);
  });
  test("nothing near: no snap", () => {
    const r = snapMove({ x: 300, y: 500, w: 100, h: 100 }, [other], 8);
    expect(r).toEqual({ x: 300, y: 500, guides: {} });
  });
  test("resizing snaps only the moving edge, never under the minimum", () => {
    const r = snapResize({ x: 100, y: 100, w: 395, h: 100 }, "e", [other]);
    expect(r).toMatchObject({ x: 100, w: 400, guides: { x: 500 } });
    const s = snapResize({ x: 100, y: 100, w: 20, h: 10 }, "nw", []);
    expect(s).toMatchObject({ w: 96, h: 36, x: 24, y: 74 });
  });
});

describe("clampFloat", () => {
  test("keeps the card inside the window and under the title bar", () => {
    expect(clampFloat(-20, -5, { w: 300, h: 200 }, { w: 1000, h: 700 }, 40)).toEqual({ x: 0, y: 40 });
    expect(clampFloat(900, 650, { w: 300, h: 200 }, { w: 1000, h: 700 }, 40)).toEqual({ x: 700, y: 500 });
  });
  test("a card larger than the window sits at the origin", () => {
    expect(clampFloat(50, 50, { w: 2000, h: 2000 }, { w: 1000, h: 700 }, 40)).toEqual({ x: 0, y: 40 });
  });
});

describe("sidebar sections", () => {
  test("dropping on the sidebar lands before the first section whose middle is below the pointer", () => {
    const items = [{ id: "b", top: 100, bottom: 140 }, { id: "a", top: 40, bottom: 80 }, { id: "c", top: 160, bottom: 200 }];
    expect(sectionDropTarget(items, 30)).toEqual({ beforeId: "a", lineY: 40 });
    expect(sectionDropTarget(items, 95)).toEqual({ beforeId: "b", lineY: 100 });
    expect(sectionDropTarget(items, 150)).toEqual({ beforeId: "c", lineY: 160 });
    expect(sectionDropTarget(items, 300)).toEqual({ beforeId: null, lineY: 200 });
    expect(sectionDropTarget([], 50)).toEqual({ beforeId: null, lineY: 50 });
  });
  test("moveBefore reorders and leaves bad input alone", () => {
    const o = ["a", "b", "c", "d"];
    expect(moveBefore(o, "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(moveBefore(o, "a", null)).toEqual(["b", "c", "d", "a"]);
    expect(moveBefore(o, "b", "b")).toBe(o);
    expect(moveBefore(o, "x", "a")).toBe(o);
    expect(moveBefore(o, "a", "x")).toBe(o);
  });
});


test("test panels: test-1 to test-20 only", () => {
  expect(isTestKind("test-3")).toBe(true);
  expect(isTestKind("test-99")).toBe(false);
});
