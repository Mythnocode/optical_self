import csv
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from canvas_bilstm import PATHS, TARGET, _load, _vector, sequence
from machine_learning.datasets.sequence_export import SEQUENCE_NUMERIC_COLUMNS, export_sequence_long_table


def test_prediction_matches_training_rows(tmp_path):
    path = Path(__file__).resolve().parents[1] / "frontend_canvas/default-simulation.json"
    project = json.loads(path.read_text("utf8"))["project"]
    vector = _vector(project, 4.11)
    vector[1] += 0.03
    manifest = SimpleNamespace(dataset_id="dataset-test", metadata={"source_project": project}, target_names=[TARGET])
    sample = dict(valid=True, feature_values=dict(zip(PATHS, vector)), target_values={TARGET: 0.5})
    store = SimpleNamespace(dataset_dir=lambda _: tmp_path, iter_samples=lambda _: [sample] * 10)
    export_sequence_long_table(manifest, store)
    with (tmp_path / "sequence_samples.csv").open(encoding="utf-8-sig") as handle:
        rows = list(csv.DictReader(handle))[:4]
    assert sequence(project, vector) == {
        "element_types": [row["element_type"] for row in rows],
        "numeric_values": [[float(row[key]) for key in SEQUENCE_NUMERIC_COLUMNS] for row in rows],
    }


def test_reject_wrong_dataset_before_model_load(tmp_path):
    folder = tmp_path / "bilstm-test"
    folder.mkdir()
    (folder / "canvas_dataset.txt").write_text("dataset-original", encoding="utf8")
    with pytest.raises(ValueError, match="不匹配"):
        _load(tmp_path, SimpleNamespace(model_id=folder.name, dataset_id="dataset-other"))
