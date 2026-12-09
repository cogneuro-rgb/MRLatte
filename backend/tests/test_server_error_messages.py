"""A failure the app didn't expect reaches the user as one short sentence with
a next step, not a Python traceback: workers used to send up to 1,000
characters of stderr straight into a toast. The full text goes to the log."""
import logging

import deps


TRACEBACK = """Traceback (most recent call last):
  File "lnm_worker.py", line 238, in <module>
    main()
  File "lnm_backend.py", line 120, in __init__
    z = np.load(bundle_path)
FileNotFoundError: [Errno 2] No such file or directory: 'lnm_bundle_d100.npz'
"""


def test_a_traceback_becomes_its_last_line_and_a_next_step(caplog):
    with caplog.at_level(logging.ERROR, logger=deps.logger.name):
        e = deps.server_error("Lesion network mapping", TRACEBACK)
    assert e.status_code == 500
    assert e.detail.startswith("Lesion network mapping failed (FileNotFoundError:")
    assert "Traceback" not in e.detail and "lnm_worker.py" not in e.detail
    assert e.detail.endswith("Try again; if it keeps happening, restart MRLatte.")
    assert "Traceback" in caplog.text  # the whole thing is logged


def test_an_exception_keeps_its_message():
    e = deps.server_error("ROI creation", ValueError("radius must be positive"))
    assert e.detail == ("ROI creation failed (radius must be positive). "
                        "Try again; if it keeps happening, restart MRLatte.")


def test_no_cause_text_still_reads_well():
    assert deps.server_error("Conversion", "").detail == (
        "Conversion failed. Try again; if it keeps happening, restart MRLatte.")


def test_a_very_long_reason_is_cut():
    assert len(deps.server_error("Dissection", "x" * 5000).detail) < 300
