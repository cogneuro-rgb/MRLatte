"""The atlas-overlap tables and the LNM permutation maps, made faster: each must
give what the slower code it replaced gave.

* ho_overlap counts every label in one pass instead of one full-volume scan
  per label (AAL, 166 labels: 1.7 s -> 0.18 s on a real dissection).
* tracts4d_overlap opens the 4-D stack once. Each frame read used to reopen
  the .nii.gz and decompress it from the start (HCP842: 36 s -> 1.4 s).
* Connectome._maps_from_w keeps the per-voxel variance in float32. np.cov
  returned float64, which turned A (282k x 100) into float64 on every
  permutation (LNM specificity, 100 permutations: 16 s -> 5.2 s).
"""
import json

import nibabel as nib
import numpy as np

import worker_common as wc

AFF = np.diag([2.0, 2.0, 2.0, 1.0])


def _labels(tmp_path, ids):
    p = tmp_path / "a.labels.json"
    p.write_text(json.dumps([{"value": int(i), "name": f"R{i}"} for i in ids]))
    return p.name


def _old_ho_rows(a, dm_data, labels):
    """The per-label loop ho_overlap used to run."""
    rows = []
    dm_nonzero = dm_data > 0
    for label_id, region_name in labels.items():
        region_mask = (a == label_id)
        hit_voxels = int(np.sum(region_mask & dm_nonzero))
        if hit_voxels == 0:
            continue
        region_voxels = int(np.sum(region_mask))
        rows.append({
            "label": label_id, "name": region_name, "region_voxels": region_voxels,
            "hit_voxels": hit_voxels,
            "pct_region": round(100 * hit_voxels / max(region_voxels, 1), 1),
            "streamline_density": int(dm_data[region_mask].sum()),
        })
    rows.sort(key=lambda r: r["hit_voxels"], reverse=True)
    return rows


def test_ho_overlap_matches_the_per_label_loop(tmp_path):
    rng = np.random.default_rng(3)
    shape = (30, 34, 28)
    # Labels named but absent, voxels whose value no label names, and ties in
    # hit_voxels (the sort must keep the label-file order for those).
    atlas = rng.integers(0, 60, shape).astype(np.int16)
    atlas[0, 0, :5] = 900
    nib.save(nib.Nifti1Image(atlas, AFF), tmp_path / "a.nii.gz")
    names = [*range(1, 50), 70, 71]
    lab = _labels(tmp_path, names)
    dm = (rng.random(shape) < 0.2) * rng.integers(1, 9, shape)
    dm_img = nib.Nifti1Image(dm.astype(np.int16), AFF)
    dm_data = np.asarray(dm_img.dataobj, dtype=int)

    got = wc.ho_overlap(tmp_path, dm_img, dm_data, "a.nii.gz", lab)
    labels = {i: f"R{i}" for i in names}
    assert got == _old_ho_rows(atlas.astype(int), dm_data, labels)
    assert got and not any(r["label"] in (70, 71) for r in got)


def _write_4d(tmp_path, T=12, shape=(20, 22, 18)):
    rng = np.random.default_rng(5)
    stack = (rng.random((*shape, T)) < 0.15).astype(np.uint8)
    nib.save(nib.Nifti1Image(stack, AFF), tmp_path / "t.nii.gz")
    dm = (rng.random(shape) < 0.3) * rng.integers(1, 5, shape)
    return stack, nib.Nifti1Image(dm.astype(np.int16), AFF)


def test_tracts4d_overlap_matches_a_whole_stack_read(tmp_path):
    stack, dm_img = _write_4d(tmp_path)
    lab = _labels(tmp_path, range(1, stack.shape[3] + 1))
    got = wc.tracts4d_overlap(tmp_path, dm_img, np.asarray(dm_img.dataobj, int), "t.nii.gz", lab)

    dens = np.asarray(dm_img.dataobj, dtype=int)
    want = []
    for t in range(stack.shape[3]):
        m = stack[..., t] > 0
        hit = m & (dens > 0)
        if hit.sum():
            want.append({"label": t + 1, "name": f"R{t + 1}", "region_voxels": int(m.sum()),
                         "hit_voxels": int(hit.sum()),
                         "pct_region": round(100 * int(hit.sum()) / max(int(m.sum()), 1), 1),
                         "streamline_density": int(dens[hit].sum())})
    want.sort(key=lambda r: r["hit_voxels"], reverse=True)
    assert got == want


def test_tracts4d_overlap_opens_the_stack_once(tmp_path, monkeypatch):
    stack, dm_img = _write_4d(tmp_path)
    lab = _labels(tmp_path, range(1, stack.shape[3] + 1))
    from nibabel import openers
    opened = []
    real = openers.Opener.__init__

    def counting(self, fileish, *args, **kwargs):
        if str(fileish).endswith("t.nii.gz"):
            opened.append(1)
        real(self, fileish, *args, **kwargs)

    monkeypatch.setattr(openers.Opener, "__init__", counting)
    wc.tracts4d_overlap(tmp_path, dm_img, np.asarray(dm_img.dataobj, int), "t.nii.gz", lab)
    # A fixed few (header, the held-open handle), not one per frame as before.
    assert len(opened) <= 3, f"opened {len(opened)} times for {stack.shape[3]} frames"


def _toy_connectome(V=4000, D=12, N=40, seed=0):
    """A Connectome with only what _maps_from_w reads, at the real dtypes."""
    import lnm_backend
    rng = np.random.default_rng(seed)
    c = object.__new__(lnm_backend.Connectome)
    c.A = rng.standard_normal((V, D)).astype(np.float32)
    L = rng.standard_normal((N, D, D)).astype(np.float32) * 0.3
    c.covs = (np.einsum("nij,nkj->nik", L, L) + np.eye(D, dtype=np.float32)).astype(np.float32)
    c.N = N
    c._var_node = np.einsum("ndd->nd", c.covs)
    return c


def _old_maps(c, w):
    """_maps_from_w as it was (np.cov's float64 covariance)."""
    wS = np.einsum("d,ndc->nc", w, c.covs)
    var_seed = np.einsum("nc,c->n", wS, w)
    denom = np.sqrt(np.clip(var_seed[:, None] * c._var_node, 1e-12, None))
    zc = np.arctanh(np.clip(wS / denom, -0.999999, 0.999999))
    mean_z = zc.mean(0); Cz = np.cov(zc, rowvar=False)
    z_map = c.A @ mean_z
    var_map = ((c.A @ Cz) * c.A).sum(1)
    return z_map / (np.sqrt(var_map / c.N) + 1e-12), z_map


def test_lnm_maps_stay_float32_and_match_the_float64_maths():
    c = _toy_connectome()
    w = c.A[:30].mean(0)
    t_new, z_new = c._maps_from_w(w)
    t_old, z_old = _old_maps(c, w)
    # float32 through the per-voxel variance: no float64 copy of A per call.
    assert t_new.dtype == np.float32 and z_new.dtype == np.float32
    np.testing.assert_array_equal(z_new, z_old)
    np.testing.assert_allclose(t_new, t_old, rtol=2e-5, atol=1e-6)
