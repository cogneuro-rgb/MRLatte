import { zoneIn } from "@/components/Movable";

// A tile 400 wide, 300 tall.
const r = { left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 };

test("the middle adds a tab; the outer quarter on each side splits that side", () => {
  expect(zoneIn(r, 200, 150)).toBe("center");
  expect(zoneIn(r, 20, 150)).toBe("left");
  expect(zoneIn(r, 390, 150)).toBe("right");
  expect(zoneIn(r, 200, 10)).toBe("top");
  expect(zoneIn(r, 200, 290)).toBe("bottom");
});

test("over the viewer (no tabs) the nearest side, even in the middle", () => {
  expect(zoneIn(r, 150, 150, { center: false })).toBe("left");
  expect(zoneIn(r, 300, 150, { center: false })).toBe("right");
});

test("a zone holds near its border, so the preview doesn't flicker", () => {
  // Just outside the middle (its border is at x = 100): still a tab if it was one.
  expect(zoneIn(r, 95, 150, { prev: "center" })).toBe("center");
  expect(zoneIn(r, 95, 150)).toBe("left");
  // Just inside the middle: still the side if it was that.
  expect(zoneIn(r, 105, 150, { prev: "left" })).toBe("left");
});

test("a sweep across a tile changes zone only twice", () => {
  let prev = null;
  const seq = [];
  for (let x = 1; x < 400; x += 3) {
    const z = zoneIn(r, x, 150 + Math.sin(x) * 4, { prev });
    if (z !== prev) seq.push(z);
    prev = z;
  }
  expect(seq).toEqual(["left", "center", "right"]);
});

test("a small tile keeps every zone reachable", () => {
  const s = { left: 0, top: 0, right: 160, bottom: 110, width: 160, height: 110 };
  expect(zoneIn(s, 80, 55)).toBe("center");
  expect(zoneIn(s, 5, 55)).toBe("left");
  expect(zoneIn(s, 80, 4)).toBe("top");
});
