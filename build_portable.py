r"""Build with .venv\Scripts\python.exe build_portable.py on Windows x64."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile, ZIP_DEFLATED
from import_canvas_runtime import ROOT, RUNTIME, digest

BUILD = ROOT / 'build' / 'portable'
BUILD.mkdir(parents=True, exist_ok=True)
PYTHON = BUILD / 'python.zip'
APP = BUILD / 'canvas.zip'


def pack_runtime():
    if sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32 or sys.prefix == sys.base_prefix:
        raise RuntimeError('Use the Windows x64 Python 3.12 project venv')
    base = Path(sys.base_prefix)
    site = Path(sys.prefix) / 'Lib/site-packages'
    vs = Path(os.environ['ProgramFiles']) / 'Microsoft Visual Studio'
    crt = sorted(vs.glob('*/*/VC/Redist/MSVC/*/x64/Microsoft.VC143.CRT'))[-1]
    with ZipFile(PYTHON, 'w', ZIP_DEFLATED, compresslevel=4) as z:
        for name in ('python.exe', 'python312.dll', 'python3.dll', 'LICENSE.txt'):
            z.write(base / name, name)
        for path in crt.glob('*.dll'):
            z.write(path, path.name)
        for folder in (base / 'DLLs', base / 'Lib', site):
            for path in sorted(folder.rglob('*')):
                relative = path.relative_to(folder)
                if not path.is_file() or '__pycache__' in relative.parts or path.suffix in ('.pyc','.whl','.pdb'):
                    continue
                if folder == base / 'Lib' and relative.parts[0] in ('site-packages','test','idlelib','ensurepip'):
                    continue
                if folder == site:
                    if relative.parts[0].startswith(('pytest-', '_pytest', 'pytest', 'iniconfig', 'pluggy')):
                        continue
                    if relative.parts[:2] == ('torch','include') or 'tests' in relative.parts:
                        continue
                    if path.suffix == '.lib':
                        continue
                z.write(path, path.relative_to(Path(sys.prefix) if folder == site else base))
        z.writestr('python312._pth', '.\nLib\nDLLs\nLib/site-packages\nimport site\n')
    print('Python runtime:', PYTHON.stat().st_size, flush=True)


def pack_app():
    with ZipFile(APP, 'w', ZIP_DEFLATED) as z:
        z.write(ROOT / 'run_canvas.py','run_canvas.py')
        z.write(ROOT / 'canvas_local.py','canvas_local.py')
        z.write(ROOT / 'canvas_ai.py','canvas_ai.py')
        z.write(ROOT / 'canvas_profiles.py','canvas_profiles.py')
        z.write(ROOT / 'canvas_bilstm.py','canvas_bilstm.py')
        for name in ('canvas_fields.py', 'canvas_dataset.py', 'canvas_models.py', 'native/build/canvas_fields.dll'):
            z.write(ROOT / name, name)
        for path in (ROOT / 'frontend_canvas').iterdir():
            if path.suffix in ('.css','.js','.html','.json','.txt') and not path.name.endswith('.test.js'):
                z.write(path, path.relative_to(ROOT))
        llama = ROOT / 'llama'
        if llama.is_dir():
            for path in llama.rglob('*'):
                if path.is_file() and path.suffix.lower() != '.gguf':
                    z.write(path, path.relative_to(ROOT))
        manifest = RUNTIME / 'manifest.json'
        z.write(manifest, manifest.relative_to(ROOT))
        for name, expected in json.loads(manifest.read_text('utf8'))['sha256'].items():
            path = (RUNTIME / name).resolve(strict=True)
            if not path.is_relative_to(RUNTIME) or digest(path) != expected:
                raise ValueError(name)
            z.write(path, path.relative_to(ROOT))


def compile_launcher():
    source = (ROOT / 'CanvasLauncher.cs').read_text('utf8')
    for key, path in [('PY', PYTHON), ('APP', APP)]:
        with path.open('rb') as stream:
            key_hash = hashlib.file_digest(stream,'sha256').hexdigest()[:16]
        source = source.replace('__' + key + 'HASH__', key_hash)
    (BUILD / 'Launcher.cs').write_text(source,encoding='utf-8-sig')
    csc = Path(os.environ['SystemRoot']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    target = ROOT / 'dist' / 'OpticalCanvas-AI-CPP-x64.exe'
    target.parent.mkdir(exist_ok=True)
    subprocess.run([str(csc), '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
                    '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
                    '/resource:python.zip,Python', '/resource:canvas.zip,Canvas',
                    '/out:' + str(target), 'Launcher.cs'], cwd=BUILD, check=True)
    print(target, target.stat().st_size)


if __name__ == '__main__':
    if '--reuse-python' not in sys.argv:
        pack_runtime()
    pack_app()
    compile_launcher()
