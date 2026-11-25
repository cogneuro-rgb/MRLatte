// Browser-side volumetric analysis on niivue NVImage objects.
// vol.img is the typed array of stored values; niivue does NOT apply hdr.scl_slope/
// scl_inter to it (cal_min/cal_max and global_min/max are in the scaled units).
// vol.img is in the FILE's voxel order: hdr.dims and hdr.affine (rows) describe
// it. vol.dimsRAS / vol.matRAS describe NiiVue's reoriented RAS frame instead
// (matRAS stored row by row), which only the drawing bitmap is laid out in.

import { downloadBlob } from "@/lib/download";

/**
 * The voxel grid `vol.img` is laid out in: { dims: [nx, ny, nz], A } with A
 * the 3x4 voxel -> world-mm rows. A NiiVue volume: the file's own order
 * (hdr.dims, hdr.affine). An array in NiiVue's RAS frame (the drawing, marked
 * `rasOrder`), or a volume without a header: dimsRAS (or dims) and matRAS.
 * Pairing `img` with matRAS instead put a flipped MNI mask in the wrong
 * hemisphere, centred at its voxel indices (lib/voxelGrid.test.js).
 */
export function voxelGrid(vol) {
  if (!vol) return null;
  const h = vol.hdr;
  if (!vol.rasOrder && h?.affine && h?.dims && h.dims[1] > 0 && h.dims[2] > 0 && h.dims[3] > 0) {
    return { dims: [h.dims[1], h.dims[2], h.dims[3]], A: [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => h.affine[r][c])) };
  }
  const d = vol.dimsRAS || vol.dims;
  if (!d) return null;
  const M = vol.matRAS;
  const A = M ? [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => M[4 * r + c])) : [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
  return { dims: [d[1], d[2], d[3]], A };
}

export function getDims(vol) {
  return voxelGrid(vol)?.dims || null;
}

/** Whether two volumes' images share a grid: the same dimensions AND the same
 *  voxel -> mm mapping (equal dimensions alone also match a flipped copy). */
export function sameVoxelGrid(a, b, tol = 1e-3) {
  const ga = voxelGrid(a);
  const gb = voxelGrid(b);
  if (!ga || !gb || ga.dims.some((n, i) => n !== gb.dims[i])) return false;
  return ga.A.every((row, r) => row.every((v, c) => Math.abs(v - gb.A[r][c]) <= tol * Math.max(1, Math.abs(v))));
}

/**
 * The colour range a layer gets when it is locked to its visibility values
 * (`meta` is its overlayMeta: invertThreshold, global_min, global_max): the
 * span of the values that are visible. A window shows [lo, hi]; an inverted
 * threshold (the stat-map default, e.g. hide −1…1) shows what lies outside it,
 * out to the data's extremes — locking to [lo, hi] there would saturate every
 * visible voxel.
 */
export function lockedColorRange(meta, lo, hi) {
  const gmin = meta?.global_min, gmax = meta?.global_max;
  if (!meta?.invertThreshold || !Number.isFinite(gmin) || !Number.isFinite(gmax)) return [lo, hi];
  return [lo > gmin ? gmin : hi, hi < gmax ? gmax : lo];
}

/**
 * Robust intensity range [loVal, hiVal] at the given percentiles (default
 * 2%–98%), for one-click auto-contrast. A percentile window ignores the
 * extreme outliers that make a full min–max window look washed out. Builds a
 * 256-bin histogram over the finite, non-zero voxels in a single pass, then
 * reads back the percentile bin edges. The bounds are in displayed units
 * (hdr.scl_slope/scl_inter applied, like cal_min/cal_max). Returns null if
 * there's no usable data.
 */
export function robustRange(vol, loPct = 0.02, hiPct = 0.98) {
  const img = vol?.img;
  if (!img || !img.length) return null;
  // First pass: min/max over finite voxels (skip exact zeros — usually
  // background — so the window tracks the actual signal).
  let mn = Infinity, mx = -Infinity, n = 0;
  for (let i = 0; i < img.length; i++) {
    const v = img[i];
    if (!Number.isFinite(v) || v === 0) continue;
    if (v < mn) mn = v;
    if (v > mx) mx = v;
    n++;
  }
  if (n === 0 || mx <= mn) return mx > mn ? [mn, mx] : null;
  // Second pass: histogram.
  const BINS = 256;
  const hist = new Uint32Array(BINS);
  const scale = (BINS - 1) / (mx - mn);
  for (let i = 0; i < img.length; i++) {
    const v = img[i];
    if (!Number.isFinite(v) || v === 0) continue;
    hist[Math.round((v - mn) * scale)]++;
  }
  const loCount = n * loPct;
  const hiCount = n * hiPct;
  let cum = 0, loBin = 0, hiBin = BINS - 1, gotLo = false;
  for (let b = 0; b < BINS; b++) {
    cum += hist[b];
    if (!gotLo && cum >= loCount) { loBin = b; gotLo = true; }
    if (cum >= hiCount) { hiBin = b; break; }
  }
  const loVal = mn + loBin / scale;
  const hiVal = mn + hiBin / scale;
  const [lo, hi] = hiVal > loVal ? [loVal, hiVal] : [mn, mx];
  // Raw → displayed units, as niivue does (slope 0/NaN means 1, inter NaN 0).
  // Linear, so mapping the two edges is enough; a negative slope swaps them.
  const s = vol.hdr?.scl_slope, t = vol.hdr?.scl_inter;
  const slope = Number.isFinite(s) && s !== 0 ? s : 1;
  const inter = Number.isFinite(t) ? t : 0;
  const a = lo * slope + inter, b = hi * slope + inter;
  return a < b ? [a, b] : [b, a];
}

/**
 * Bin counts of a volume's non-zero, finite voxel values across [min, max],
 * for rendering a histogram under a threshold slider. Zero voxels are
 * skipped (usually background), matching robustRange's convention.
 */
export function histogram(vol, bins = 64, min, max) {
  const img = vol?.img;
  if (!img || !img.length) return null;
  const mn = Number.isFinite(min) ? min : vol.global_min ?? 0;
  const mx = Number.isFinite(max) ? max : vol.global_max ?? 1;
  if (!(mx > mn)) return null;
  const counts = new Array(bins).fill(0);
  const scale = (bins - 1) / (mx - mn);
  for (let i = 0; i < img.length; i++) {
    const v = img[i];
    if (!Number.isFinite(v) || v === 0) continue;
    if (v < mn || v > mx) continue;
    counts[Math.round((v - mn) * scale)]++;
  }
  return { counts, min: mn, max: mx };
}

/** Determinant of the 3x3 spatial block of a column-major voxel→mm mat4.
 *  |det| is the volume of one voxel in mm³. */
export function affineDet3(M) {
  if (!M) return 0;
  const m0 = M[0], m1 = M[1], m2 = M[2];
  const m4 = M[4], m5 = M[5], m6 = M[6];
  const m8 = M[8], m9 = M[9], m10 = M[10];
  return (
    m0 * (m5 * m10 - m9 * m6) -
    m4 * (m1 * m10 - m9 * m2) +
    m8 * (m1 * m6 - m5 * m2)
  );
}

/** A voxel of `vol.img` (its own grid, see voxelGrid) to world mm. */
export function voxToMM(vol, [i, j, k]) {
  const g = voxelGrid(vol);
  if (!g) return [i, j, k];
  return g.A.map((r) => r[0] * i + r[1] * j + r[2] * k + r[3]);
}

/**
 * World-mm location to navigate to for an integer-labelled atlas region.
 * Center of mass of every voxel carrying `labelValue`, snapped to the nearest
 * voxel that actually holds that label — some atlases (e.g. Harvard-Oxford
 * cortical) store a region bilaterally under ONE label whose raw centroid lands
 * on the midline outside the region, so the snap keeps the crosshair on
 * coloured cortex. Returns null if no loaded voxel carries the label.
 *
 * IMPORTANT — coordinate frame: niivue keeps `vol.img` in the file's NATIVE
 * voxel order (`hdr.dims`, indexed `i + nx*(j + ny*k)`, matching NVImage's
 * getValues), and `hdr.affine` is the native-voxel→world-mm sform. `matRAS`/
 * `voxToMM`/`dimsRAS` instead describe niivue's RAS-reoriented frame, so pairing
 * them with raw `img` indices is wrong for any atlas whose native orientation
 * isn't already RAS (the AAL/HO atlases here are LIA) — it lands the crosshair
 * outside the brain. So this iterates and converts entirely in the native frame.
 */
export function regionCentroidMM(vol, labelValue) {
  const hdr = vol?.hdr;
  const A = hdr?.affine;
  if (!vol?.img || !A || !hdr?.dims) return null;
  const nx = hdr.dims[1], ny = hdr.dims[2], nz = hdr.dims[3];
  if (!(nx > 0 && ny > 0 && nz > 0)) return null;
  const img = vol.img;
  if (img.length < nx * ny * nz) return null;
  const lab = Math.round(labelValue);
  let count = 0, cx = 0, cy = 0, cz = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (Math.round(img[i + nx * (j + ny * k)]) === lab) { count++; cx += i; cy += j; cz += k; }
      }
    }
  }
  if (count === 0) return null;
  const ci = cx / count, cj = cy / count, ck = cz / count;
  // Snap to the nearest in-region voxel so the crosshair lands ON the label.
  let bi = Math.min(nx - 1, Math.max(0, Math.round(ci)));
  let bj = Math.min(ny - 1, Math.max(0, Math.round(cj)));
  let bk = Math.min(nz - 1, Math.max(0, Math.round(ck)));
  if (Math.round(img[bi + nx * (bj + ny * bk)]) !== lab) {
    let best = Infinity;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (Math.round(img[i + nx * (j + ny * k)]) === lab) {
            const d = (i - ci) * (i - ci) + (j - cj) * (j - cj) + (k - ck) * (k - ck);
            if (d < best) { best = d; bi = i; bj = j; bk = k; }
          }
        }
      }
    }
  }
  // hdr.affine is row-major [row][col], native voxel → world mm.
  return [
    A[0][0] * bi + A[0][1] * bj + A[0][2] * bk + A[0][3],
    A[1][0] * bi + A[1][1] * bj + A[1][2] * bk + A[1][3],
    A[2][0] * bi + A[2][1] * bj + A[2][2] * bk + A[2][3],
  ];
}

// The same functions under the names ClusterPanel uses (they were the
// file-grid versions while voxToMM/mmToVox still read matRAS).
export const nativeDims = (vol) => getDims(vol);
export const nativeVoxToMM = (vol, ijk) => voxToMM(vol, ijk);
export const nativeMMToVox = (vol, mm) => mmToVox(vol, mm);

/** World mm to a (fractional) voxel of `vol.img`: the inverse of voxToMM. */
export function mmToVox(vol, mm) {
  const g = voxelGrid(vol);
  if (!g) return [...mm];
  const [a, b, c] = g.A;
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  if (!det) return [...mm];
  const x = mm[0] - a[3], y = mm[1] - b[3], z = mm[2] - c[3];
  return [
    ((b[1] * c[2] - b[2] * c[1]) * x - (a[1] * c[2] - a[2] * c[1]) * y + (a[1] * b[2] - a[2] * b[1]) * z) / det,
    (-(b[0] * c[2] - b[2] * c[0]) * x + (a[0] * c[2] - a[2] * c[0]) * y - (a[0] * b[2] - a[2] * b[0]) * z) / det,
    ((b[0] * c[1] - b[1] * c[0]) * x - (a[0] * c[1] - a[1] * c[0]) * y + (a[0] * b[1] - a[1] * b[0]) * z) / det,
  ];
}

export function invertMat4(m) {
  const [
    a00, a01, a02, a03,
    a10, a11, a12, a13,
    a20, a21, a22, a23,
    a30, a31, a32, a33,
  ] = m;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  const invDet = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * invDet,
    (a02 * b10 - a01 * b11 - a03 * b09) * invDet,
    (a31 * b05 - a32 * b04 + a33 * b03) * invDet,
    (a22 * b04 - a21 * b05 - a23 * b03) * invDet,
    (a12 * b08 - a10 * b11 - a13 * b07) * invDet,
    (a00 * b11 - a02 * b08 + a03 * b07) * invDet,
    (a32 * b02 - a30 * b05 - a33 * b01) * invDet,
    (a20 * b05 - a22 * b02 + a23 * b01) * invDet,
    (a10 * b10 - a11 * b08 + a13 * b06) * invDet,
    (a01 * b08 - a00 * b10 - a03 * b06) * invDet,
    (a30 * b04 - a31 * b02 + a33 * b00) * invDet,
    (a21 * b02 - a20 * b04 - a23 * b00) * invDet,
    (a11 * b07 - a10 * b09 - a12 * b06) * invDet,
    (a00 * b09 - a01 * b07 + a02 * b06) * invDet,
    (a31 * b01 - a30 * b03 - a32 * b00) * invDet,
    (a20 * b03 - a21 * b01 + a22 * b00) * invDet,
  ];
}

export function findClusters(vol, threshold, sign = "pos", minSize = 10) {
  if (!vol || !vol.img) return { clusters: [], stats: { reason: "no img" } };
  const dims = nativeDims(vol);
  if (!dims) return { clusters: [], stats: { reason: "no dims" } };
  const [nx, ny, nz] = dims;
  const data = vol.img;
  const N = nx * ny * nz;
  if (data.length < N) return { clusters: [], stats: { reason: `len ${data.length} < ${N}` } };

  // Diagnostics
  let aboveCount = 0;
  let maxVal = -Infinity;
  let minVal = Infinity;
  for (let i = 0; i < N; i++) {
    const v = data[i];
    if (v > maxVal) maxVal = v;
    if (v < minVal) minVal = v;
    if (sign === "pos" && v >= threshold) aboveCount++;
    else if (sign === "neg" && v <= -threshold) aboveCount++;
    else if (sign === "abs" && Math.abs(v) >= threshold) aboveCount++;
  }

  const mask = new Uint8Array(N);
  for (let idx = 0; idx < N; idx++) {
    const v = data[idx];
    let keep = false;
    if (sign === "pos") keep = v >= threshold;
    else if (sign === "neg") keep = v <= -threshold;
    else keep = Math.abs(v) >= threshold;
    mask[idx] = keep ? 1 : 0;
  }

  const visited = new Uint8Array(N);
  const clusters = [];
  const idxOf = (i, j, k) => i + nx * (j + ny * k);
  for (let k0 = 0; k0 < nz; k0++) {
    for (let j0 = 0; j0 < ny; j0++) {
      for (let i0 = 0; i0 < nx; i0++) {
        const start = idxOf(i0, j0, k0);
        if (!mask[start] || visited[start]) continue;
        const queue = [start];
        visited[start] = 1;
        let head = 0;
        const members = [];
        let peakIdx = start;
        let peakVal = Math.abs(data[start]);
        let sumI = 0, sumJ = 0, sumK = 0;
        while (head < queue.length) {
          const cur = queue[head++];
          members.push(cur);
          const ci = cur % nx;
          const cj = Math.floor(cur / nx) % ny;
          const ck = Math.floor(cur / (nx * ny));
          sumI += ci; sumJ += cj; sumK += ck;
          const av = Math.abs(data[cur]);
          if (av > peakVal) { peakVal = av; peakIdx = cur; }
          const neigh = [
            [ci - 1, cj, ck], [ci + 1, cj, ck],
            [ci, cj - 1, ck], [ci, cj + 1, ck],
            [ci, cj, ck - 1], [ci, cj, ck + 1],
          ];
          for (const [ni, nj, nk] of neigh) {
            if (ni < 0 || ni >= nx || nj < 0 || nj >= ny || nk < 0 || nk >= nz) continue;
            const nidx = idxOf(ni, nj, nk);
            if (mask[nidx] && !visited[nidx]) {
              visited[nidx] = 1;
              queue.push(nidx);
            }
          }
        }
        if (members.length < minSize) continue;
        const peakI = peakIdx % nx;
        const peakJ = Math.floor(peakIdx / nx) % ny;
        const peakK = Math.floor(peakIdx / (nx * ny));
        const centerI = sumI / members.length;
        const centerJ = sumJ / members.length;
        const centerK = sumK / members.length;
        clusters.push({
          size: members.length,
          peakValue: data[peakIdx],
          peakVox: [peakI, peakJ, peakK],
          peakMM: nativeVoxToMM(vol, [peakI, peakJ, peakK]),
          centerVox: [centerI, centerJ, centerK],
          centerMM: nativeVoxToMM(vol, [centerI, centerJ, centerK]),
        });
      }
    }
  }
  clusters.sort((a, b) => b.size - a.size);
  return {
    clusters,
    stats: {
      dataLen: data.length,
      voxels: N,
      minVal,
      maxVal,
      aboveThreshold: aboveCount,
      clustersFound: clusters.length,
    },
  };
}

/**
 * Compute lesion ∩ atlas overlap with affine-aware sampling.
 * Works even when lesion and atlas live in different grids.
 */
export function computeAtlasOverlap(lesionVol, atlasVol, labelMap) {
  if (!lesionVol?.img || !atlasVol?.img) return { rows: [], stats: { reason: "missing img" } };
  const lDims = getDims(lesionVol);
  const aDims = getDims(atlasVol);
  if (!lDims || !aDims) return { rows: [], stats: { reason: "missing dims" } };
  const [lnx, lny, lnz] = lDims;
  const [anx, any, anz] = aDims;

  const lImg = lesionVol.img;
  const aImg = atlasVol.img;
  const sameGrid = sameVoxelGrid(lesionVol, atlasVol) && lImg.length >= lnx * lny * lnz;

  const lesionByRegion = {};
  const regionCount = {};
  let totalLesion = 0;

  if (sameGrid) {
    for (let i = 0; i < lImg.length; i++) {
      const a = Math.round(aImg[i] || 0);
      if (a > 0) regionCount[a] = (regionCount[a] || 0) + 1;
      if (lImg[i] > 0) {
        totalLesion++;
        if (a > 0) lesionByRegion[a] = (lesionByRegion[a] || 0) + 1;
      }
    }
  } else {
    // Affine-aware path: for each lesion voxel, map to MNI mm,
    // then map MNI mm to atlas voxel via inverse atlas affine.
    // Also count total atlas region sizes by iterating atlas grid once.
    for (let k = 0; k < anz; k++) {
      for (let j = 0; j < any; j++) {
        for (let i = 0; i < anx; i++) {
          const a = Math.round(aImg[i + anx * (j + any * k)] || 0);
          if (a > 0) regionCount[a] = (regionCount[a] || 0) + 1;
        }
      }
    }
    for (let k = 0; k < lnz; k++) {
      for (let j = 0; j < lny; j++) {
        for (let i = 0; i < lnx; i++) {
          if (lImg[i + lnx * (j + lny * k)] <= 0) continue;
          totalLesion++;
          const mm = voxToMM(lesionVol, [i, j, k]);
          const [ai, aj, ak] = mmToVox(atlasVol, mm).map(Math.round);
          if (ai < 0 || ai >= anx || aj < 0 || aj >= any || ak < 0 || ak >= anz) continue;
          const a = Math.round(aImg[ai + anx * (aj + any * ak)] || 0);
          if (a > 0) lesionByRegion[a] = (lesionByRegion[a] || 0) + 1;
        }
      }
    }
  }

  // `n` is counted in LESION voxels (one increment per lesion voxel), but
  // `regionCount` is counted in ATLAS voxels (one increment per atlas voxel).
  // Dividing them directly is a unit mismatch that scales percentOfRegion by
  // the voxel-volume ratio — a 1 mm lesion against a 2 mm atlas reported ~8x
  // the true fraction, a 0.737 mm native-grid lesion ~20x. Convert the
  // numerator to the atlas's voxel volume so both sides are the same unit.
  // The ratio is exactly 1 on the sameGrid path, which is therefore unchanged.
  const lesionVoxMM3 = Math.abs(affineDet3(lesionVol.matRAS));
  const atlasVoxMM3 = Math.abs(affineDet3(atlasVol.matRAS));
  const voxVolRatio =
    lesionVoxMM3 > 0 && atlasVoxMM3 > 0 ? lesionVoxMM3 / atlasVoxMM3 : 1;

  const rows = [];
  for (const [k, n] of Object.entries(lesionByRegion)) {
    const lab = parseInt(k, 10);
    const tot = regionCount[lab] || 0;
    rows.push({
      label: lab,
      regionName: labelMap?.[lab] || `region-${lab}`,
      voxelCount: n,
      percentOfLesion: totalLesion > 0 ? (n / totalLesion) * 100 : 0,
      percentOfRegion: tot > 0 ? ((n * voxVolRatio) / tot) * 100 : 0,
    });
  }
  rows.sort((a, b) => b.voxelCount - a.voxelCount);
  return {
    rows,
    stats: {
      sameGrid, totalLesion, regions: Object.keys(lesionByRegion).length,
      voxVolRatio,
    },
  };
}

export function clustersToCSV(clusters, atlasName = null, labelAtPeak = null) {
  const headers = ["cluster", "size_voxels", "peak_value",
    "peak_mni_x", "peak_mni_y", "peak_mni_z",
    "center_mni_x", "center_mni_y", "center_mni_z"];
  if (atlasName) headers.push(`${atlasName}_region`);
  const lines = [headers.join(",")];
  clusters.forEach((c, i) => {
    const row = [i + 1, c.size, c.peakValue.toFixed(4),
      c.peakMM[0].toFixed(1), c.peakMM[1].toFixed(1), c.peakMM[2].toFixed(1),
      c.centerMM[0].toFixed(1), c.centerMM[1].toFixed(1), c.centerMM[2].toFixed(1)];
    if (atlasName && labelAtPeak) row.push(`"${labelAtPeak(c.peakMM) || ""}"`);
    lines.push(row.join(","));
  });
  return lines.join("\n");
}

/**
 * One table from several atlases' overlap breakdowns ({ atlasName, rows }),
 * each row tagged with the atlas it came from. Atlases keep the order given,
 * rows keep their order within each atlas (inbox 2 Nov: several atlases at
 * once, with a column saying which atlas a row is from).
 */
export function flattenOverlap(breakdowns) {
  return (breakdowns || []).flatMap((b) => (b.rows || []).map((r) => ({ ...r, atlasName: b.atlasName })));
}

export function overlapToCSV(rows) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const headers = ["atlas", "region", "voxels", "percent_of_lesion", "percent_of_region"];
  const lines = [headers.join(",")];
  for (const r of rows) {
    lines.push([q(r.atlasName), q(r.regionName), r.voxelCount, r.percentOfLesion.toFixed(2), r.percentOfRegion.toFixed(2)].join(","));
  }
  return lines.join("\n");
}

export function downloadText(filename, text, mime = "text/csv") {
  downloadBlob(new Blob([text], { type: mime }), filename);
}
