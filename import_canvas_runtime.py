"""Copy backend files from a local checkout without executing the source project."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / ".canvas-runtime"
DLL = "native/build/optical_native.dll"
PACKAGES = (
    "backend", "optical_core", "optical_runtime", "shared_contracts",
    "shared_ports", "shared_presentation", "machine_learning", "teaching_runtime",
    "help_runtime", "data_templates", "resources", "native", "requirements",
    "run_backend.py",
)


def digest(file):
    return sha256(file.read_bytes()).hexdigest()


def install(source):
    source = source.resolve(strict=True)
    if source == ROOT or source in ROOT.parents:
        raise ValueError("Choose a separate source checkout")
    if RUNTIME.exists():
        raise FileExistsError("A canvas runtime is already installed; no files were overwritten.")
    git = ["git", "--no-optional-locks", "-C", str(source)]
    tracked = subprocess.check_output([*git, "ls-files", "-z", "--", *PACKAGES])
    files = set(tracked.decode().rstrip("\0").split("\0")) | {DLL}
    if not {"backend/optical_ml_app/main.py", "native/optical_native_core.cpp"} <= files:
        raise ValueError("Missing optical backend or native source")
    revision = subprocess.check_output([*git, "rev-parse", "HEAD"], text=True).strip()
    hashes = {}
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".import-") as temporary:
        dest = Path(temporary) / "runtime"
        for relative in sorted(files):
            src = source / relative
            if not src.resolve(strict=True).is_relative_to(source) or not src.is_file():
                raise ValueError(relative)
            target = dest / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, target)
            hashes[relative] = digest(target)
            if hashes[relative] != digest(src):
                raise OSError(f"Copy verification failed: {relative}")
        manifest = {"revision": revision, "sha256": hashes}
        (dest / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        dest.rename(RUNTIME)
    print(f"Verified {len(files)} files, revision {revision}, native DLL {hashes[DLL]}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    install(parser.parse_args().source)
