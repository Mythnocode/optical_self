from __future__ import annotations

from optical_runtime.dependency_graph import build_project_dependency_keys


def test_native_gui_tilt_unit_is_part_of_overlap_dependency_key():
    project = {
        "source": {"wavelength_nm": 780.0},
        "receiver": {"tilt_x_deg": 0.0, "tilt_y_deg": 0.0},
        "surfaces": [],
    }
    key0 = build_project_dependency_keys(project, {"hybrid": {"tilt_x_urad": 0.0}})["overlap"]
    key20 = build_project_dependency_keys(project, {"hybrid": {"tilt_x_urad": 20_000.0}})["overlap"]
    assert key0 != key20
