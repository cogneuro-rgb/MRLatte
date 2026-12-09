"""The bundled MNI152 template's two voxel-to-world transforms must agree.

Its qform once had the scaling but no translation while the sform held the
MNI offset, so a tool that prefers the qform (ITK: ANTs, ITK-SNAP) placed the
template, and anything that copied its header, ~150 mm away from where
nibabel, FSL and niivue put it."""
from pathlib import Path

import nibabel as nib
import numpy as np

TEMPLATE = Path(__file__).resolve().parents[2] / "data" / "modules" / "atlases" / "mni152" / "mni152.nii.gz"


def test_template_qform_matches_sform():
    h = nib.load(TEMPLATE).header
    assert int(h["qform_code"]) > 0 and int(h["sform_code"]) > 0
    np.testing.assert_allclose(h.get_qform(), h.get_sform(), atol=1e-4)
