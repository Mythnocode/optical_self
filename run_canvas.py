"""Serve the canvas and one isolated optical API on loopback."""
import os
from pathlib import Path
import socket
import sys

ROOT = Path(__file__).resolve().parent
RUNTIME = ROOT / ".canvas-runtime"


def main(portable_dir=None, *, port=None, data_dir=None):
    if portable_dir is not None:
        import threading
        import time

        log = (portable_dir / "server.log").open("w", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = log
        if not (RUNTIME / "manifest.json").is_file():
            raise RuntimeError("Missing bundled native runtime")
    accelerated = (RUNTIME / "manifest.json").is_file()
    engine = RUNTIME if accelerated else ROOT
    port = port or (8017 if accelerated else 8016)
    os.chdir(engine)
    sys.path.insert(0, str(engine))
    os.environ["OPTICAL_BACKEND_PORT"] = str(port)
    if accelerated:
        # Never share job recovery or cached results with the original service.
        os.environ["USER_DATA_DIR"] = str(data_dir or (portable_dir or ROOT) / "user_data" / "canvas-native")
        os.environ["OPTICAL_NATIVE_DLL"] = str(engine / "native/build/optical_native.dll")
        os.environ["OPTICAL_NATIVE"] = "1"
        from backend.optical_ml_app.import_safety import sanitize_stdlib_shadowing_paths

        sanitize_stdlib_shadowing_paths()
    else:
        os.environ.setdefault("USER_DATA_DIR", str(ROOT / "user_data" / "canvas"))

    # Keep one native/BLAS thread per independent sample in spawned workers.
    from backend.optical_ml_app.runtime_env import configure_native_thread_limits
    configure_native_thread_limits()
    os.environ.setdefault("OPTICAL_NATIVE_THREADS", "1")
    import uvicorn
    from fastapi.responses import FileResponse, RedirectResponse
    from fastapi.staticfiles import StaticFiles

    with socket.socket() as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", port))
        listener.listen(128)

        # Spawned workers inherit the import path and DLL setting, not the app.
        if accelerated:
            from optical_core.physics.geometric.solvers.native_trace import native_available

            if not native_available():
                raise RuntimeError("The copied optical native library failed to load.")
        from backend.optical_ml_app.main import app
        sys.path.append(str(ROOT))
        from canvas_ai import install

        install(app, port)
        from canvas_dataset import install as install_dataset
        install_dataset(app)
        import json
        from canvas_bilstm import install as install_bilstm
        install_bilstm(app, json.loads((ROOT / "frontend_canvas/default-simulation.json").read_text("utf8")))

        @app.get("/", include_in_schema=False)
        def home():
            return RedirectResponse("/canvas/")

        @app.get("/canvas-project", include_in_schema=False)
        def project():
            return FileResponse(ROOT / "frontend_canvas/default-simulation.json")

        @app.get("/canvas-runtime", include_in_schema=False)
        def runtime():
            return {"copied_backend": accelerated, "native_loaded": accelerated}

        class CanvasFiles(StaticFiles):
            async def get_response(self, path, scope):
                response = await super().get_response(path, scope)
                # Releases share a loopback origin, so revalidate even on a warm browser cache.
                response.headers["Cache-Control"] = "no-cache"
                return response

        app.mount("/canvas", CanvasFiles(directory=ROOT / "frontend_canvas", html=True))
        print(f"Canvas http://127.0.0.1:{port}/canvas/  backend={engine}", flush=True)
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port))
        if portable_dir is not None:
            def watch_launcher():
                # A blocking ReadFile can stall Windows spawn workers that inherit stdin.
                import _winapi
                import msvcrt
                pipe = msvcrt.get_osfhandle(sys.stdin.fileno())
                while True:
                    try:
                        _winapi.PeekNamedPipe(pipe, 0)
                    except OSError:
                        break
                    time.sleep(0.3)
                server.should_exit = True

            def signal_ready():
                while not server.started and not server.should_exit:
                    time.sleep(0.1)
                if server.started:
                    (portable_dir / "ready").touch()

            threading.Thread(target=signal_ready, daemon=True).start()
            threading.Thread(target=watch_launcher, daemon=True).start()
        server.run(sockets=[listener])


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--portable":
        main(Path(sys.argv[2]).resolve())
    else:
        main()
