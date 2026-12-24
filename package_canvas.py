"""Build a canvas source distribution without local jobs or developer files."""
import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from import_canvas_runtime import PACKAGES, ROOT, RUNTIME, digest


def build(native=False):
    files = {ROOT / name for name in ("run_canvas.py", "canvas_ai.py", "canvas_local.py", "canvas_profiles.py", "import_canvas_runtime.py", "README.md", "start_canvas.cmd")}
    files.add(ROOT / "canvas_bilstm.py")
    files.update(ROOT / name for name in ("canvas_dataset.py", "canvas_fields.py", "canvas_models.py", "native/canvas_fields.cpp"))
    if (ROOT / "native/build/canvas_fields.dll").exists():
        files.add(ROOT / "native/build/canvas_fields.dll")
    for name in (*PACKAGES, "frontend_canvas"):
        source = ROOT / name
        if source.is_file():
            files.add(source)
            continue
        for path in source.rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts and not path.name.endswith(".test.js"):
                if path.suffix in {".py", ".js", ".css", ".html", ".json", ".yaml", ".csv",
                                   ".jsonl", ".glb", ".txt", ".md", ".db", ".npy", ".joblib",
                                   ".cpp", ".bat", ".exe", ".dll"}:
                    files.add(path)
    license_dir = ROOT / "llama"
    if license_dir.is_dir():
        for path in license_dir.glob("*LICENSE*.txt"):
            files.add(path)
    if native:
        manifest = RUNTIME / "manifest.json"
        files.add(manifest)
        for name, expected in json.loads(manifest.read_text("utf8"))["sha256"].items():
            path = (RUNTIME / name).resolve(strict=True)
            if not path.is_relative_to(RUNTIME) or digest(path) != expected:
                raise ValueError(f"Invalid runtime file: {name}")
            files.add(path)
    target = ROOT / "dist" / ("optical-canvas-native.zip" if native else "optical-canvas.zip")
    target.parent.mkdir(exist_ok=True)
    temp = target.with_suffix(".tmp")
    with ZipFile(temp, "w", ZIP_DEFLATED) as archive:
        for path in sorted(files):
            if not path.resolve().is_relative_to(ROOT):
                raise ValueError(path)
            archive.write(path, path.relative_to(ROOT).as_posix())
    temp.replace(target)
    print(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--native", action="store_true", help="Include the verified local runtime")
    build(parser.parse_args().native)
