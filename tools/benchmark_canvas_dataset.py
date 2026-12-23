"""Compare identical high-precision canvas datasets without touching the user's jobs."""
import json
import math
import os
from pathlib import Path
import statistics
import sys
import tempfile
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / ".canvas-runtime"


def main():
    sys.path[:0] = [str(RUNTIME), str(ROOT)]
    os.environ.update(OPTICAL_NATIVE="1", OPTICAL_NATIVE_DLL=str(RUNTIME / "native/build/optical_native.dll"))
    from backend.optical_ml_app.runtime_env import configure_native_thread_limits
    configure_native_thread_limits()
    from canvas_bilstm import PATHS
    from canvas_dataset import generate
    from shared_presentation.dataset_generation import generation_payload
    from shared_contracts.datasets import DatasetGenerationRequest

    sample = json.loads((ROOT / "frontend_canvas/default-simulation.json").read_text("utf8"))
    data = generation_payload(sample["project"], dict(
        family="sequence", variable_paths=PATHS, dataset_name="benchmark",
        sample_count=50, target="耦合效率", random_seed=42,
    ))
    request = DatasetGenerationRequest.model_validate(data)
    context = SimpleNamespace(cancellation=SimpleNamespace(is_cancelled=False), progress=None)
    times = {}
    reference = None
    for turn in range(3):
        modes = [(1, 0), (8, 0), (8, 1)]
        for threads, cpp in modes[turn:] + modes[:turn]:
            os.environ.update(OPTICAL_BATCH_THREAD_COUNT=str(threads), CANVAS_FIELDS=str(cpp))
            with tempfile.TemporaryDirectory() as folder:
                m = generate(context, request, folder)
                meta = m.metadata
                ms = meta["canvas_elapsed_ms"]
                assert meta["canvas_native_fields"] == bool(cpp)
                assert meta["trace_backend_sample_counts"] == {"cpp_native": m.valid_sample_count + m.failed_sample_count}
                assert m.valid_sample_count == 50
                path = Path(folder) / m.dataset_id / "samples.jsonl"
                rows = [json.loads(line) for line in path.read_text("utf8").splitlines()]
                if reference is None:
                    reference = rows
                errors = dict(coupling_efficiency=0., coupling_loss_db=0.)
                for a, b in zip(reference, rows, strict=True):
                    for key in ("feature_values", "valid", "failure_code", "split", "converged"):
                        assert a[key] == b[key], key
                    if a["valid"]:
                        for k in errors:
                            x, y = a["target_values"][k], b["target_values"][k]
                            assert math.isclose(x, y, abs_tol=1e-10, rel_tol=1e-12), (k, x, y)
                            errors[k] = max(errors[k], abs(x-y))
                mode = (meta["batch_workers"], cpp)
                times.setdefault(mode, []).append(ms)
                print(mode, ms, "ms", len(rows), "attempts", errors, flush=True)
    print("median ms", {mode: statistics.median(values) for mode, values in times.items()})


if __name__ == "__main__":
    main()
