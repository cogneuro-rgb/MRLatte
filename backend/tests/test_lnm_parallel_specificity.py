"""LNM specificity permutations run on threads, with the matrix library held to
one thread while they do (several threads each calling a multi-threaded OpenBLAS
deadlocked in testing). These check that it gives the sequential answer, draws
the random lesions in the same order, reports progress, puts the library's
thread count back, and falls back to one thread when the switch isn't found.
"""
import threading

import numpy as np
import pytest

import lnm_backend


def _toy(V=3000, D=10, N=30, seed=0):
    rng = np.random.default_rng(seed)
    c = object.__new__(lnm_backend.Connectome)
    c.A = rng.standard_normal((V, D)).astype(np.float32)
    L = rng.standard_normal((N, D, D)).astype(np.float32) * 0.3
    c.covs = (np.einsum("nij,nkj->nik", L, L) + np.eye(D, dtype=np.float32)).astype(np.float32)
    c.N = N
    c._var_node = np.einsum("ndd->nd", c.covs)
    c._degree = np.abs(rng.standard_normal(V)).astype(np.float32) + 1
    c.coords = rng.uniform(0, 40, (V, 3)).astype(np.float32)
    c.brain = np.ones(V, bool)
    return c


def _run(c, workers, nperm=24, progress_cb=None, seed=3):
    les = np.zeros(c.A.shape[0], bool); les[:40] = True
    stat = c.metric_from_w(c.A[les].mean(0), True, "t")
    return c.specificity(stat, 40, True, "t", 1.0, nperm, np.arange(c.A.shape[0]),
                         0.05, False, np.random.default_rng(seed), chunk=4,
                         progress_cb=progress_cb, workers=workers)


def test_threads_give_the_sequential_result():
    c = _toy()
    seq, par = _run(c, workers=1), _run(c, workers=4)
    np.testing.assert_array_equal(seq["sig_pos"], par["sig_pos"])
    np.testing.assert_array_equal(seq["sig_neg"], par["sig_neg"])
    np.testing.assert_allclose(seq["z"], par["z"], atol=1e-5)


def test_lesions_are_drawn_in_rng_order(monkeypatch):
    # A stand-in switch, so threads run even where numpy has no OpenBLAS
    # (macOS wheels use Accelerate: there the code stays on one thread).
    state = {"n": 4}
    monkeypatch.setattr(lnm_backend, "_blas_threads",
                        lambda: (lambda: state["n"], lambda n: state.update(n=n)))
    c = _toy()
    seen = {}
    real = lnm_backend.Connectome.metric_from_w

    def record(self, w, da, metric):
        seen.setdefault(threading.get_ident(), []).append(w.copy())
        return real(self, w, da, metric)

    def draws(workers):
        seen.clear()
        monkeypatch.setattr(lnm_backend.Connectome, "metric_from_w", record)
        _run(c, workers)
        monkeypatch.setattr(lnm_backend.Connectome, "metric_from_w", real)
        return {tuple(np.round(w, 6)) for ws in seen.values() for w in ws}, len(seen)

    one, _ = draws(1)
    four, threads = draws(4)
    # The same random lesions (the RNG is only read on the calling thread),
    # computed on more than one thread. The first draw is the observed stat.
    assert one == four
    assert threads > 1


def test_progress_reaches_the_total_and_only_goes_up():
    c = _toy()
    calls = []
    _run(c, workers=4, nperm=22, progress_cb=lambda d, t: calls.append((d, t)))
    done = [d for d, _ in calls]
    assert done == sorted(done) and done[-1] == 22
    assert all(t == 22 for _, t in calls)
    assert len(calls) >= 22 // 4


def test_blas_thread_count_is_restored(monkeypatch):
    state = {"n": 6, "during": set()}
    monkeypatch.setattr(lnm_backend, "_blas_threads",
                        lambda: (lambda: state["n"], lambda n: state.update(n=n)))
    c = _toy()
    real = lnm_backend.Connectome.metric_from_w

    def spy(self, *a):
        state["during"].add(state["n"])
        return real(self, *a)

    monkeypatch.setattr(lnm_backend.Connectome, "metric_from_w", spy)
    les = np.zeros(c.A.shape[0], bool); les[:40] = True
    stat = real(c, c.A[les].mean(0), True, "t")
    c.specificity(stat, 40, True, "t", 1.0, 12, np.arange(c.A.shape[0]),
                  0.05, False, np.random.default_rng(0), workers=3)
    assert state["during"] == {1}
    assert state["n"] == 6


def test_restored_even_when_a_permutation_fails(monkeypatch):
    state = {"n": 6}
    monkeypatch.setattr(lnm_backend, "_blas_threads",
                        lambda: (lambda: state["n"], lambda n: state.update(n=n)))
    c = _toy()

    def boom(self, *a):
        raise RuntimeError("boom")

    monkeypatch.setattr(lnm_backend.Connectome, "metric_from_w", boom)
    with pytest.raises(RuntimeError):
        c.specificity(np.zeros(c.A.shape[0], np.float32), 40, True, "t", 1.0, 8,
                      np.arange(c.A.shape[0]), 0.05, False, np.random.default_rng(0),
                      workers=3)
    assert state["n"] == 6


def test_no_thread_switch_means_one_thread(monkeypatch):
    monkeypatch.setattr(lnm_backend, "_blas_threads", lambda: None)
    c = _toy()
    threads = set()
    real = lnm_backend.Connectome.metric_from_w

    def spy(self, *a):
        threads.add(threading.get_ident())
        return real(self, *a)

    monkeypatch.setattr(lnm_backend.Connectome, "metric_from_w", spy)
    _run(c, workers=4)
    assert threads == {threading.get_ident()}


def test_the_real_switch_is_found_and_round_trips():
    ctl = lnm_backend._blas_threads()
    if ctl is None:
        pytest.skip("no OpenBLAS thread switch in this numpy")
    get, put = ctl
    before = get()
    try:
        put(1)
        assert get() == 1
    finally:
        put(before)
    assert get() == before


def test_default_worker_count_is_capped():
    assert lnm_backend._perm_workers(None, 100) <= 16
    assert lnm_backend._perm_workers(None, 3) <= 3
    assert lnm_backend._perm_workers(8, 100) == 8
    assert lnm_backend._perm_workers(0, 100) == 1


def test_permutation_maps_skip_the_unused_correlations(monkeypatch):
    c = _toy()
    w = c.A[:40].mean(0)
    want = c._adjust(c._maps_from_w(w)[0])[0]
    calls = []
    real = np.corrcoef
    monkeypatch.setattr(np, "corrcoef", lambda *a, **k: calls.append(1) or real(*a, **k))
    got = c.metric_from_w(w, True, "t")
    np.testing.assert_array_equal(got, want)
    assert calls == []
