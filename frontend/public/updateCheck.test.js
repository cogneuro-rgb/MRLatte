"use strict";
// Plain-Node unit tests for updateCheck.js — no Electron, no build step.
//
//   cd frontend && node public/updateCheck.test.js
const assert = require("assert");
const { isNewer, readRelease, RELEASES_PAGE } = require("./updateCheck");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    console.error(`NOT OK - ${name}`);
    console.error(`    ${e.message}`);
    process.exitCode = 1;
  }
}

test("compares x.y.z numerically, v optional", () => {
  assert.strictEqual(isNewer("v0.6.1", "0.6.0"), true);
  assert.strictEqual(isNewer("0.10.0", "0.9.9"), true);
  assert.strictEqual(isNewer("v0.6.0", "0.6.0"), false);
  assert.strictEqual(isNewer("v0.5.9", "0.6.0"), false);
  assert.strictEqual(isNewer("modules-v1", "0.6.0"), false);
  assert.strictEqual(isNewer("v0.7.0-beta", "0.6.0"), false);
});

test("tells only of a newer, published release, linking the repo's releases", () => {
  const rel = { tag_name: "v0.7.0", html_url: `${RELEASES_PAGE}tag/v0.7.0` };
  assert.deepStrictEqual(readRelease(rel, "0.6.0"), { latest: "0.7.0", url: `${RELEASES_PAGE}tag/v0.7.0` });
  assert.strictEqual(readRelease({ ...rel, html_url: "https://example.com/x" }, "0.6.0").url, RELEASES_PAGE);
  assert.deepStrictEqual(readRelease({ ...rel, prerelease: true }, "0.6.0"), { latest: null });
  assert.deepStrictEqual(readRelease({ ...rel, draft: true }, "0.6.0"), { latest: null });
  assert.deepStrictEqual(readRelease(rel, "0.7.0"), { latest: null });
  assert.deepStrictEqual(readRelease(null, "0.6.0"), { latest: null });
});

console.log(`${passed} passed`);
