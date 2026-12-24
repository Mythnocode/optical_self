from types import SimpleNamespace

import numpy as np
import pytest

from canvas_dataset import canvas_request, worker_count
from canvas_fields import field_kernels, library
from shared_contracts.datasets import ParameterDefinition, DatasetGenerationRequest


def test_canvas_sampling_intersects_only_l2_and_preserves_request():
    def parameter(index):
        return ParameterDefinition(name="r", unit="mm", path=f"surfaces[{index}].radius_mm",
                                   lower_bound=3.4, upper_bound=5.1)
    req = DatasetGenerationRequest.model_construct(
        parameters=[parameter(0), parameter(2)], targets=["coupling_efficiency"], precision="standard")
    bounded = canvas_request(req)
    assert bounded.parameters[0] == req.parameters[0]
    assert bounded.parameters[1].lower_bound == 3.5
    assert bounded.parameters[1].upper_bound == 5
    assert req.parameters[1].lower_bound == 3.4
    assert bounded.precision == "high"


def test_worker_cap(monkeypatch):
    monkeypatch.setattr("os.cpu_count", lambda: 24)
    monkeypatch.setattr("os.process_cpu_count", lambda: 24, raising=False)
    monkeypatch.delenv("OPTICAL_BATCH_THREAD_COUNT", raising=False)
    assert worker_count(50) == 8
    assert worker_count(3) == 3
    monkeypatch.setenv("OPTICAL_BATCH_THREAD_COUNT", "1")
    assert worker_count(50) == 1


@pytest.mark.skipif(library() is None, reason="Build native/canvas_fields.cpp for native parity")
@pytest.mark.parametrize("order", ["C", "F"])
def test_native_reductions_and_layout(order, monkeypatch):
    from optical_core.physics.wave.solvers import advanced_propagation as w
    from optical_core.physics.hybrid.solvers import cartesian_pupil_propagation as p
    from optical_core.physics.hybrid.solvers import fiber_coupling as f
    monkeypatch.setenv("CANVAS_FIELDS", "1")
    rng = np.random.default_rng(42)
    grid = SimpleNamespace(x_mm=np.arange(65), y_mm=np.arange(33), dx_mm=.003, dy_mm=.005)
    def field(layout):
        values = rng.normal(size=(33, 65)) + 1j * rng.normal(size=(33, 65))
        return SimpleNamespace(grid=grid, values=values.copy(order=layout))
    a, b = field(order), field("C")
    def evaluate():
        d = f.decompose_scalar_overlap(a, b)
        return [w._field_power(a.values, .003, .005), p._intensity_rmse(a.values, b.values),
                p._complex_overlap(a.values, b.values), d.complex_overlap,
                d.intensity_only_efficiency, d.phase_matching_efficiency]
    before = evaluate()
    with field_kernels() as native:
        assert native
        np.testing.assert_allclose(evaluate(), before, rtol=1e-12, atol=1e-14)
    assert evaluate() == before


@pytest.mark.parametrize("axis", [0, 1, -1])
def test_buffered_czt_equivalence(axis):
    from canvas_fields import buffered_czt
    from scipy.signal import CZT
    rng = np.random.default_rng(41)
    x = rng.normal(size=(55, 96)) + 1j * rng.normal(size=(55, 96))
    original = x.copy()
    kwargs = dict(n=x.shape[axis], m=71, w=np.exp(-.013j))
    expected = CZT(**kwargs)(x, axis=axis)
    actual = buffered_czt(CZT)(**kwargs)(x, axis=axis)
    np.testing.assert_allclose(actual, expected, rtol=1e-12, atol=1e-13)
    np.testing.assert_array_equal(x, original)
