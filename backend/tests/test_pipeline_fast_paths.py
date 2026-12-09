"""Second round of speed-ups; each must give what the code it replaced gave.

* target_filtered_with_progress tests every point in one numpy pass per chunk
  instead of DIPY's Python loop per streamline (S35, 479k streamlines:
  3.5 s -> 0.9 s per dissection).
* An LNM worker resolves atlases from the atlas_dir its parent passes in, so
  it never imports deps (FastAPI and the app config: ~0.7 s per job).
* The One-Click Summary runs dissection and LNM at the same time: neither
  reads the other's result (17.7 s -> 11.5 s).
"""
import asyncio
import json
import subprocess
import sys
import threading
import time
from pathlib import Path

import numpy as np
import pytest

import deps
import worker_common as wc

BACKEND = Path(__file__).resolve().parents[1]


# --------------------------------------------------------------------------- #
# Streamline filter
# --------------------------------------------------------------------------- #

def _tractogram(n=3000, dims=(40, 44, 36), seed=1):
    from dipy.tracking.streamline import Streamlines
    rng = np.random.default_rng(seed)
    aff = np.array([[-2.0, 0, 0, 78], [0, 2.0, 0, -112], [0, 0, 2.0, -70], [0, 0, 0, 1]])
    sls = []
    for i in range(n):
        k = 0 if i % 97 == 0 else int(rng.integers(1, 60))  # some empty ones
        vox = rng.uniform(0, np.array(dims) - 1, (1, 3)) + np.cumsum(rng.normal(0, 0.7, (k, 3)), 0)
        vox = np.clip(vox, 0, np.array(dims) - 1.0)
        sls.append((vox @ aff[:3, :3].T + aff[:3, 3]).astype(np.float32))
    mask = np.zeros(dims, bool)
    mask[12:20, 15:24, 10:17] = True
    return Streamlines(sls), aff, mask


def _dipy(streamlines, aff, mask):
    from dipy.tracking.utils import target
    return list(target(streamlines, aff, mask, include=True))


def _same(a, b):
    return len(a) == len(b) and all(np.array_equal(x, y) for x, y in zip(a, b))


def test_filter_selects_what_dipy_target_selects():
    sl, aff, mask = _tractogram()
    calls = []
    got = wc.target_filtered_with_progress(sl, aff, mask, lambda *a: calls.append(a),
                                           "filter", 0.3, 0.9, "Selecting")
    want = _dipy(sl, aff, mask)
    assert 0 < len(want) < len(sl)
    assert _same(got, want)
    # Real progress, one report per chunk, ending at the stage's top.
    assert len(calls) == 25 and calls[-1][1] == pytest.approx(0.9)


def test_filter_accepts_a_plain_list():
    """dissect_between filters the list the first pass returned."""
    sl, aff, mask = _tractogram()
    first = _dipy(sl, aff, mask)
    mask_b = np.zeros_like(mask)
    mask_b[14:18, 18:22, 12:15] = True
    got = wc.target_filtered_with_progress(first, aff, mask_b, lambda *a: None,
                                           "filter", 0, 1, "B")
    assert _same(got, _dipy(first, aff, mask_b))


@pytest.mark.parametrize("shift", [-10.0, 10.0])
def test_filter_refuses_points_outside_the_mask_like_dipy(shift):
    sl, aff, mask = _tractogram(n=50)
    out = list(sl)
    out[7] = out[7] + np.float32(shift * 50)  # 7 is past the first chunk boundary
    with pytest.raises(ValueError, match="outside of target_mask"):
        _dipy(out, aff, mask)
    with pytest.raises(ValueError, match="outside of target_mask"):
        wc.target_filtered_with_progress(out, aff, mask, lambda *a: None, "f", 0, 1, "m")


def test_filter_of_nothing_is_nothing():
    _, aff, mask = _tractogram(n=1)
    assert wc.target_filtered_with_progress([], aff, mask, lambda *a: None, "f", 0, 1, "m") == []


# --------------------------------------------------------------------------- #
# LNM worker without deps
# --------------------------------------------------------------------------- #

def test_lnm_atlas_paths_resolve_without_importing_deps(tmp_path):
    code = f"""
import sys
sys.path.insert(0, {str(BACKEND)!r})
import atlas_registry, lnm_backend
atlas_registry.set_atlas_dir({str(tmp_path)!r})
print(lnm_backend.mni152_brain_mask_path())
print(atlas_registry.atlas_dir())
print("deps" in sys.modules)
"""
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                         check=True, cwd=tmp_path).stdout.split("\n")
    assert out[0].startswith(str(tmp_path))
    assert Path(out[1]) == tmp_path
    assert out[2] == "False"


def test_lnm_worker_sets_the_atlas_dir_it_is_given():
    src = (BACKEND / "lnm_worker.py").read_text()
    assert "atlas_registry.set_atlas_dir(cfg.get(\"atlas_dir\"))" in src


def test_atlas_dir_without_override_is_deps(monkeypatch, tmp_path):
    import atlas_registry
    monkeypatch.setattr(atlas_registry, "_atlas_dir_override", None)
    monkeypatch.setattr(deps, "ATLAS_DIR", tmp_path)
    assert atlas_registry.atlas_dir() == tmp_path


# --------------------------------------------------------------------------- #
# One-Click Summary: dissection and LNM at once
# --------------------------------------------------------------------------- #

def _summary_env(tmp_path, monkeypatch):
    tract = tmp_path / "t.trk"; tract.write_bytes(b"x")
    bundle = tmp_path / "b.npz"; bundle.write_bytes(b"x")
    monkeypatch.setattr(deps, "GLOBAL_TRACT_FILE", tract)
    monkeypatch.setattr(deps, "LNM_BUNDLE", bundle)
    monkeypatch.setattr(deps, "dipy_installed", lambda: True)

    async def no_overlap(*a, **k):
        return None, "overlap stage disabled"
    monkeypatch.setattr(deps, "_summary_overlap_stage", no_overlap)


def test_summary_runs_dissection_and_lnm_at_the_same_time(tmp_path, monkeypatch):
    _summary_env(tmp_path, monkeypatch)
    spans, render_cfg = {}, {}

    def fake(script, config, workdir, timeout, job_id=None):
        name = Path(script).name
        if name == "summary_render_worker.py":
            render_cfg.update(config)
            return {"artifacts": [], "lesion_name": "x"}
        t0 = time.monotonic()
        Path(config["status_path"]).write_text(json.dumps({"progress": 0.5, "message": name}))
        time.sleep(0.6)
        spans[name] = (t0, time.monotonic())
        return {"ok": name}
    monkeypatch.setattr(deps, "_run_worker_json", fake)

    job_id = "test-job-concurrent-stages"
    (deps.SUMMARY_RESULTS_DIR / job_id).mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    asyncio.run(deps._run_summary_job(job_id, tmp_path / "lesion.nii.gz",
                                      {"stages": {"overlap": False, "retino": False}}))
    took = time.monotonic() - t0

    status = json.loads((deps.SUMMARY_RESULTS_DIR / job_id / "status.json").read_text())
    assert status["stage"] == "done", status
    (d0, d1), (l0, l1) = spans["dissect_worker.py"], spans["lnm_worker.py"]
    assert d0 < l1 and l0 < d1, "the two stages did not overlap"
    assert took < 1.1
    assert render_cfg["dissect"]["info"] == {"ok": "dissect_worker.py"}
    assert render_cfg["lnm"]["info"] == {"ok": "lnm_worker.py"}


def test_summary_keeps_one_stage_when_the_other_fails(tmp_path, monkeypatch):
    _summary_env(tmp_path, monkeypatch)
    render_cfg = {}

    def fake(script, config, workdir, timeout, job_id=None):
        name = Path(script).name
        if name == "summary_render_worker.py":
            render_cfg.update(config)
            return {"artifacts": []}
        if name == "dissect_worker.py":
            raise RuntimeError("boom")
        return {"ok": name}
    monkeypatch.setattr(deps, "_run_worker_json", fake)

    job_id = "test-job-one-stage-fails"
    (deps.SUMMARY_RESULTS_DIR / job_id).mkdir(parents=True, exist_ok=True)
    asyncio.run(deps._run_summary_job(job_id, tmp_path / "lesion.nii.gz",
                                      {"stages": {"overlap": False, "retino": False}}))
    assert render_cfg["dissect"] is None
    assert render_cfg["lnm"]["info"] == {"ok": "lnm_worker.py"}


def test_cancel_stops_every_live_worker_of_a_job(monkeypatch):
    class Proc:
        def __init__(self):
            self.stopped = False

        def poll(self):
            return 0 if self.stopped else None

        def terminate(self):
            self.stopped = True

    job_id = "test-job-cancel-both"
    a, b = Proc(), Proc()
    monkeypatch.setitem(deps._SUMMARY_PROCS, job_id, {a, b})
    try:
        assert deps.request_summary_cancel(job_id) is True
        assert a.stopped and b.stopped
    finally:
        deps._SUMMARY_CANCEL_FLAGS.discard(job_id)


def test_run_worker_json_tracks_concurrent_workers_separately(tmp_path, monkeypatch):
    """Two workers of one job at once: each is registered, and the first to
    finish must not unregister the other."""
    release = threading.Event()

    class Proc:
        returncode = 0

        def __init__(self, *a, **k):
            pass

        def communicate(self, timeout=None):
            release.wait(2)
            return b"{}", b""

    monkeypatch.setattr(deps.subprocess, "Popen", Proc)
    (tmp_path / "a").mkdir(); (tmp_path / "b").mkdir()
    ts = [threading.Thread(target=deps._run_worker_json,
                           args=(Path("w.py"), {}, tmp_path / d, 5, "job-x")) for d in "ab"]
    for t in ts:
        t.start()
    deadline = time.monotonic() + 2
    while len(deps._SUMMARY_PROCS.get("job-x", ())) < 2 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert len(deps._SUMMARY_PROCS.get("job-x", ())) == 2
    release.set()
    for t in ts:
        t.join()
    assert "job-x" not in deps._SUMMARY_PROCS
