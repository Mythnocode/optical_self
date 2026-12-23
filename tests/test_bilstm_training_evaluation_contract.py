from pathlib import Path


def test_bilstm_artifact_persists_point_level_evaluation_contract():
    source = Path("machine_learning/neural_networks/bilstm.py").read_text(encoding="utf-8")
    service = Path(
        "backend/optical_ml_app/application/structure_model_service.py"
    ).read_text(encoding="utf-8")

    assert '"evaluation": evaluation' in source
    assert '"actual": test_truth.tolist()' in source
    assert '"predicted": test_prediction.tolist()' in source
    assert '"residual": (test_prediction - test_truth).tolist()' in source
    assert '"evaluation": artifact["evaluation"]' in service
    assert '"training_history": artifact["history"]' in service
    assert '"training_curve_label": "验证 MSE（标准化）"' in service
