"""Four-lens sequence models and bounded genetic search for the local canvas."""
from pathlib import Path
import math
import json

from fastapi import HTTPException, Request
from pydantic import BaseModel, Field

FIELDS = ("radius_mm", "distance_to_next_mm")
PATHS = [f"surfaces[{i}].{field}" for i in range(0, 8, 2) for field in FIELDS]
TARGET = "coupling_efficiency"


class Training(BaseModel):
    dataset_id: str = Field(pattern=r"^dataset-[A-Za-z0-9_-]{1,100}$")
    epochs: int = Field(default=80, ge=1, le=300)
    seed: int = Field(default=42, ge=0, le=1000000000)


class Design(BaseModel):
    model_id: str = Field(pattern=r"^bilstm-[A-Za-z0-9_-]{1,100}$")
    dataset_id: str = Field(pattern=r"^dataset-[A-Za-z0-9_-]{1,100}$")
    radius: float = Field(ge=3.5, le=5)


class Search(Design):
    surrogate: int = Field(default=0, ge=0, le=2)
    population: int = Field(default=24, ge=4, le=100)
    generations: int = Field(default=12, ge=1, le=100)
    span: float = Field(default=2, ge=0.1, le=5)
    seed: int = Field(default=42, ge=0, le=1000000000)


def _train(context, root, config, dataset_id):
    from canvas_models import train
    return train(context, root, config, dataset_id)


def _load(root, design, index=None):
    folder = (Path(root) / design.model_id).resolve()
    marker = folder / "canvas_dataset.txt"
    if (folder.parent != Path(root).resolve() or not marker.is_file()
            or marker.read_text("utf8") != design.dataset_id):
        raise ValueError("模型与序列数据集不匹配，请重新训练当前分支")
    info = json.loads((folder / "manifest.json").read_text("utf8"))
    if index is not None:
        from canvas_models import require_quality
        require_quality(info if info.get("canvas_version") == 2 else None, index)
    if info.get("canvas_version") == 2:
        from canvas_models import Bundle, FEATURES
        if info["dataset_id"] != design.dataset_id or info["numeric_feature_names"] != FEATURES:
            raise ValueError("模型输入或数据集不匹配")
        return Bundle(folder, info, index)
    from machine_learning.neural_networks import load_bilstm
    from machine_learning.datasets.sequence_export import SEQUENCE_NUMERIC_COLUMNS
    artifact = load_bilstm(folder)
    if tuple(artifact["numeric_feature_names"]) != SEQUENCE_NUMERIC_COLUMNS or artifact["target_names"] != [TARGET]:
        raise ValueError("模型特征与四透镜序列不匹配")
    return artifact


def sequence(project, vector):
    # Match the feature order and zero defaults in export_sequence_long_table.
    from machine_learning.datasets.sequence_export import SEQUENCE_NUMERIC_COLUMNS
    receiver = project["receiver"]
    types, rows = [], []
    for i in range(0, 8, 2):
        front, back = project["surfaces"][i:i+2]
        types.append(front["material_after"])
        fields = dict(front_radius_mm=vector[i], back_radius_mm=back.get("radius_mm"),
                      thickness_mm=vector[i+1], front_conic=front.get("conic"),
                      back_conic=back.get("conic"), front_semi_aperture_mm=front.get("semi_aperture_mm"),
                      back_semi_aperture_mm=back.get("semi_aperture_mm"),
                      air_gap_after_mm=back.get("distance_to_next_mm"),
                      receiver_offset_x_um=receiver.get("offset_x_um"),
                      receiver_offset_y_um=receiver.get("offset_y_um"),
                      receiver_axial_offset_z_um=receiver.get("axial_offset_z_um"))
        rows.append([float(fields[k] or 0) for k in SEQUENCE_NUMERIC_COLUMNS])
    return {"element_types": types, "numeric_values": rows}


def _vector(project, radius):
    values = [s[k] for s in project["surfaces"][:8:2] for k in FIELDS]
    values[2] = radius
    return values


def quantitative(request):
    """Match the generator's pupil and convergence grids, keeping the viewer plots."""
    from machine_learning.datasets.generator import dataset_simulation_options
    opts = dataset_simulation_options(request.project, precision="high")
    opts["hybrid"].update(include_diagnostic_arrays=True, result_array_policy="full",
                          surface_record_mode="all", record_surface_interactions=True)
    return request.model_copy(update={"precision":"high", "options":{**request.options,"hybrid":opts["hybrid"]}})


def _search(context, root, params, template):
    import copy
    import numpy as np
    import torch
    from canvas_models import NAMES
    from optical_runtime import create_optical_simulation_engine
    from shared_contracts.simulation import SimulationRequest

    cfg = Search(**params)
    torch.set_num_threads(1)
    artifact = _load(root, cfg, cfg.surrogate)
    name = NAMES[cfg.surrogate]
    if cfg.surrogate == 1:
        artifact.trees[name].n_jobs = 1
    project = template["project"]
    initial = np.array(_vector(project, cfg.radius))
    rng = np.random.default_rng(cfg.seed)
    scale = initial * cfg.span / 100
    low, high = initial - scale, initial + scale
    low[2], high[2] = max(3.5, low[2]), min(5, high[2])
    population = rng.uniform(low, high, (cfg.population, 8))
    population[0] = initial
    history, cache = [], {}

    def score(x):
        if context.cancellation.is_cancelled:
            raise RuntimeError("GA 已取消")
        key = tuple(x)
        if key not in cache:
            v = artifact.predict(project, x)[name]
            if not math.isfinite(v):
                raise ValueError("BiLSTM 返回无效预测")
            cache[key] = float(v)
        return cache[key]

    for generation in range(cfg.generations):
        ranking = sorted(population, key=score, reverse=True)
        history.append(score(ranking[0]))
        context.progress.update(.85 * (generation+1)/cfg.generations, "bilstm_ga.generations")
        parents = np.array(ranking[:max(2, cfg.population//3)])
        a, b = parents[rng.integers(len(parents), size=(2, cfg.population))]
        cross = np.where(rng.random(a.shape) < .5, a, b)
        noise = rng.normal(size=a.shape) * scale * .25 * (rng.random(a.shape) < .25)
        population = np.clip(cross + noise, low, high)
        population[0] = parents[0]

    engine = create_optical_simulation_engine()

    def evaluate(vector):
        if context.cancellation.is_cancelled:
            raise RuntimeError("GA 已取消")
        req = copy.deepcopy(template)
        for i in range(0, 8, 2):
            req["project"]["surfaces"][i].update(radius_mm=float(vector[i]), distance_to_next_mm=float(vector[i+1]))
        from machine_learning.datasets.quality import evaluate_simulation_quality
        result = engine.evaluate(quantitative(SimulationRequest.model_validate(req)))
        value = result.metrics.get(TARGET)
        if value is None or not evaluate_simulation_quality(result, {TARGET:value}, [TARGET]).accepted:
            return None
        return float(value)

    baseline = best = evaluate(initial)
    if baseline is None:
        raise ValueError("基准方案未通过高精度光学检查")
    chosen = initial
    for i, vector in enumerate(ranking[:3]):
        context.progress.update(.88 + .035*i, "bilstm_ga.verify")
        value = evaluate(vector)
        if value is not None and value > best:
            best, chosen = value, vector
    return dict(best_variables=dict(zip(PATHS, chosen.tolist())), best_metrics={TARGET:best},
                metadata=dict(surrogate_model_id=cfg.model_id, surrogate_name=name,
                              selected_prediction=score(chosen), coarse_evaluation_source="surrogate",
                              baseline_metrics={TARGET:baseline}, surrogate_objective_calls=len(cache),
                              selected_best_is_baseline=best == baseline, predicted_history=history))


def install(app, template):
    from backend.optical_ml_app.api.responses import success
    from shared_contracts.simulation import SimulationRequest

    @app.post("/api/v1/canvas-bilstm/verify", status_code=202)
    def verify(request: Request, payload: SimulationRequest):
        job = request.app.state.services["simulation_app"].submit(quantitative(payload))
        return success(request, {"job_id": job}, status_code=202)

    @app.post("/api/v1/canvas-bilstm/train")
    def train(request: Request, cfg: Training):
        services = request.app.state.services
        root = services["structure_model_app"].model_root
        store = services["dataset_store"]
        folder = (Path(store.root) / cfg.dataset_id).resolve()
        path = folder / "sequence_samples.csv"
        if folder.parent != Path(store.root).resolve() or not path.is_file() or path.is_symlink():
            raise HTTPException(422, "请先生成当前系统的序列数据集")
        manifest = store.load_manifest(cfg.dataset_id)
        if (manifest.metadata.get("dataset_layout") != "sequence_long" or TARGET not in manifest.target_names
                or set(manifest.design_variable_paths) != set(PATHS)):
            raise HTTPException(422, "数据集不是当前四透镜序列格式")
        config = dict(dataset_path=str(path), max_epochs=cfg.epochs, random_seed=cfg.seed)
        job = services["task_manager"].submit("bilstm_structure_training", _train, str(root), config,
                                              cfg.dataset_id, timeout_seconds=1800)
        return success(request, {"job_id":job})

    @app.post("/api/v1/canvas-bilstm/predict")
    def predict(request: Request, cfg: Design):
        root = request.app.state.services["structure_model_app"].model_root
        project = template["project"]
        try:
            artifact = _load(root, cfg)
            vector = _vector(project, cfg.radius)
            if hasattr(artifact, "predict"):
                estimates = artifact.predict(project, vector)
                result = dict(predictions={TARGET: estimates["BiLSTM"]}, comparison=estimates)
            else:
                from machine_learning.neural_networks import predict_bilstm
                result = predict_bilstm(artifact, **sequence(project, vector))
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        return success(request, dict(**result, model_id=cfg.model_id))

    @app.post("/api/v1/canvas-bilstm/ga")
    def search(request: Request, cfg: Search):
        services = request.app.state.services
        root = services["structure_model_app"].model_root
        job = services["task_manager"].submit("bilstm_structure_ga_search", _search, str(root),
                                              cfg.model_dump(), template, timeout_seconds=1800)
        return success(request, {"job_id":job})
