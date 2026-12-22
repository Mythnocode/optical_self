"""Run the canvas and the existing optical API together on localhost."""
import os
from pathlib import Path
import socket

ROOT = Path(__file__).resolve().parent


def main():
    import uvicorn
    from fastapi.responses import FileResponse, RedirectResponse
    from fastapi.staticfiles import StaticFiles

    os.chdir(ROOT)
    os.environ.setdefault("USER_DATA_DIR", str(ROOT / "user_data" / "canvas"))
    with socket.socket() as listener:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", 8016))
        listener.listen(128)

        # Import only in the parent after reserving the port, as in run_backend.
        from backend.optical_ml_app.main import app

        @app.get("/", include_in_schema=False)
        def home():
            return RedirectResponse("/canvas/")

        @app.get("/canvas-project", include_in_schema=False)
        def project():
            return FileResponse(ROOT / "frontend_web/src/domain/default-simulation.json")

        app.mount("/canvas", StaticFiles(directory=ROOT / "frontend_canvas", html=True))
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=8016))
        server.run(sockets=[listener])


if __name__ == "__main__":
    main()
