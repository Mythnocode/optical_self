import json
from pathlib import Path

import numpy as np
import pytest

from canvas_bilstm import PATHS, _vector
from canvas_models import design, features, qualified, require_quality, stats
from canvas_dataset import mixed_sampling
from machine_learning.datasets import generator
from shared_contracts.datasets import DatasetGenerationRequest
from shared_contracts.project import ProjectSnapshot
from shared_presentation.dataset_generation import generation_payload
from machine_learning.features.coupling_physics import derive_coupling_physics_features


def project():
    return json.loads((Path(__file__).resolve().parents[1] /
                       "frontend_canvas/default-simulation.json").read_text("utf8"))["project"]


def test_design_features_do_not_use_targets_and_preserve_template():
    p = project()
    vec = _vector(p, 4.12)
    vec[1] += .01
    values = design(p, vec)
    assert p == project()
    p["surfaces"][2]["radius_mm"] = vec[2]
    p["surfaces"][0]["distance_to_next_mm"] = vec[1]
    physical = derive_coupling_physics_features(ProjectSnapshot.model_validate(p))
    physical["coupling_efficiency"] = 0
    assert features(vec, physical) == values
    assert len(values) == 11 and 0 < values[-1] <= 1


def test_validation_gate_rejects_constant_and_legacy_models():
    y = np.linspace(.1, .9, 25)
    assert qualified(stats(y,y))
    assert not qualified(stats(y, np.full_like(y, .5)))
    assert not qualified(dict(r2=.95,mae=.01,spread=.01))
    assert not qualified(dict(r2=.99,mae=.12,spread=1))
    with pytest.raises(ValueError):
        require_quality(None, 0)


def test_mixed_sampling_is_seeded_and_scoped():
    request = DatasetGenerationRequest.model_validate(generation_payload(project(),dict(
        family="sequence", variable_paths=PATHS, dataset_name="sampling-test", sample_count=100)))
    old = generator.create_sampling_plan
    args = (request.parameters,100,"latin_hypercube",42)
    with mixed_sampling(request) as active:
        assert active
        x = generator.create_sampling_plan(*args).values
        np.testing.assert_array_equal(x,generator.create_sampling_plan(*args).values)
    assert old is generator.create_sampling_plan
    assert np.sum(np.all(x == old(*args).values,axis=1)) == 50
    center = np.array(_vector(project(),4.088))
    assert np.sum(np.all(abs(x/center-1) <= .003, axis=1)) >= 20
