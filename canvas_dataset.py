"""Canvas dataset jobs. One bounded optical pool per job, including supplements."""
from functools import partial
from contextlib import contextmanager
import os
from pathlib import Path
from threading import Lock
from time import perf_counter
from types import SimpleNamespace

from fastapi import Request
from shared_contracts.datasets import DatasetGenerationRequest
from optical_runtime.worker_pool import OpticalWorkerPool
from machine_learning.datasets.generator import DatasetGenerator, extract_target_values
from machine_learning.datasets.quality import evaluate_simulation_quality
from machine_learning.datasets.storage import FileDatasetStore
from machine_learning.features.coupling_physics import paired_coupling_targets
from canvas_fields import field_kernels


def worker_count(count):
    cores = (getattr(os, "process_cpu_count", os.cpu_count)() or 2)
    default = max(1, min(8, cores // 2))
    wanted = int(os.getenv("OPTICAL_BATCH_THREAD_COUNT", default))
    return max(1, min(count, cores, wanted))


class DatasetPool(OpticalWorkerPool):
    def __init__(self, request, workers):
        # Random designs do not reuse traces across samples.
        super().__init__(max_workers=workers, internal_thread_limit=1, trace_cache_max_bytes=64*1024**2)
        self.targets = paired_coupling_targets(request.targets)
        self.started = perf_counter()
        self.lock = Lock()
        self.passed = set()
        self.attempts = set()

    def _run(self, request, cancellation=None):
        try:
            result = super()._run(request, cancellation)
        except Exception as error:
            # Preserve sample order and avoid replaying an entire failed batch.
            result = error
        accepted = False
        if not isinstance(result, Exception):
            try:
                values = extract_target_values(result.metrics, self.targets)
                accepted = evaluate_simulation_quality(
                    result, values, self.targets, require_converged=True
                ).accepted
            except (KeyError, TypeError, ValueError):
                pass  # The generator remains authoritative for final validation.
        with self.lock:
            self.attempts.add(request.request_id)
            if accepted:
                self.passed.add(request.request_id)
            else:
                self.passed.discard(request.request_id)
        return result

    def batch_evaluate(self, requests, cancellation=None, progress=None, **kwargs):
        # Publish only on the coordinating thread. ScaledProgressReporter keeps
        # the generator's fractions while the stage carries cumulative counts.
        def update(fraction, stage, completed_items, total_items):
            with self.lock:
                done, valid = len(self.attempts), len(self.passed)
            elapsed = max(1, round((perf_counter() - self.started) * 1000))
            progress.update(fraction, f"optics:{done}:{valid}:{elapsed}:{self.max_workers}",
                            completed_items, total_items)

        reporter = SimpleNamespace(update=update) if progress is not None else None
        return self.map(requests, cancellation=cancellation, progress=reporter)


def canvas_request(request):
    # Respect the canvas L2 limits near either endpoint without shrinking the
    # other seven training dimensions or discarding hard-to-fit labels.
    params = []
    for param in request.parameters:
        if param.path == "surfaces[2].radius_mm":
            lo, hi = max(3.5, param.lower_bound), min(5., param.upper_bound)
            if lo >= hi:
                raise ValueError("L2 采样区间必须与画布 3.5–5 mm 范围相交")
            param = param.model_copy(update={"lower_bound": lo, "upper_bound": hi})
        params.append(param)
    precision = request.precision
    if precision == "standard" and "coupling_efficiency" in request.targets:
        precision = "high"
    return request.model_copy(update={"parameters": params, "precision": precision})


@contextmanager
def mixed_sampling(request):
    """In this isolated dataset worker keep broad coverage and add local designs."""
    from machine_learning.datasets import generator
    from canvas_bilstm import PATHS
    import numpy as np
    if request.dataset_layout != "sequence_long" or {p.path for p in request.parameters} != set(PATHS):
        yield False
        return
    original = generator.create_sampling_plan
    surfaces = request.base_project.surfaces
    centers = {path: getattr(surfaces[int(path.split("[")[1].split("]")[0])], path.split(".")[1]) for path in PATHS}

    def sample(parameters, count, method, seed):
        plan = original(parameters, count, method, seed)
        center = np.array([centers[p.path] for p in parameters])
        lower = np.array([p.lower_bound for p in parameters])
        upper = np.array([p.upper_bound for p in parameters])
        order = np.random.default_rng(seed + 101).permutation(count)
        for indices, spread in [(order[:count//5], .003), (order[count//5:count//2], .02)]:
            unit = (plan.values[indices] - lower) / (upper - lower)
            lo = np.maximum(lower, center * (1 - spread))
            hi = np.minimum(upper, center * (1 + spread))
            if np.all(hi > lo):
                plan.values[indices] = lo + unit * (hi - lo)
        return plan

    generator.create_sampling_plan = sample
    try:
        yield True
    finally:
        generator.create_sampling_plan = original


def generate(context, request, dataset_root):
    store = FileDatasetStore(Path(dataset_root))
    workers = worker_count(request.sample_count)
    # The canvas requests quantitative labels. Run convergence once at high
    # precision rather than starting with a lower-resolution throwaway pass.
    request = canvas_request(request)
    start = perf_counter()
    with mixed_sampling(request) as mixed, field_kernels() as native, DatasetPool(request, workers) as pool:
        manifest = DatasetGenerator(pool, store).generate(
            request, context.cancellation, context.progress, max_workers=workers
        )
    if context.cancellation.is_cancelled or manifest.status == "cancelled":
        return manifest
    if request.dataset_layout == "sequence_long":
        from machine_learning.datasets.sequence_export import export_sequence_long_table
        manifest.metadata.update(export_sequence_long_table(manifest, store), dataset_layout="sequence_long")
    manifest.metadata.update(canvas_mixed_sampling=mixed, canvas_elapsed_ms=round(1000 * (perf_counter()-start)),
                             canvas_native_fields=native)
    store.save_manifest(manifest)
    return manifest


def install(app):
    from backend.optical_ml_app.api.responses import success
    from backend.optical_ml_app.application.dataset_service import _register_dataset_manifest

    @app.post("/api/v1/canvas-dataset/jobs", status_code=202)
    def submit(payload: DatasetGenerationRequest, request: Request):
        services = request.app.state.services
        root = str(services["dataset_store"].root)
        job = services["task_manager"].submit(
            "dataset", generate, payload, root,
            on_result=partial(_register_dataset_manifest, dataset_root=root),
            timeout_seconds=None, stall_timeout_seconds=300.0,
        )
        return success(request, {"job_id": job}, status_code=202)
