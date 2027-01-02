# 0045. Native Python apps

Date: 2026-12-19
Status: Accepted

## Context

After static sites, Node, PHP, workers and cron jobs (ADRs 0042 to 0044), Python was the
last common kind of project that still needed Docker.

## Decision

- **Detection.** A project with `requirements.txt` or `pyproject.toml` builds as Python.
  The start command comes from, in order: a `Procfile` `web:` line (`$PORT` is filled in;
  shell syntax is refused because there is no shell), Django (`manage.py` and
  `<project>/wsgi.py`, served by Gunicorn), or an `app = FastAPI()` / `Starlette()` /
  `Quart()` (Uvicorn) or `Flask()` (Gunicorn) in `main.py`, `app.py`, `application.py`,
  `wsgi.py`, `asgi.py` or `server.py`. A Node app with Python tooling beside it stays a
  Node app.
- **Python from the distribution.** `python3` and `python3-venv` are installed with
  `apt-get` the first time they are missing.
- **Build.** A virtual environment in the release (`.venv`), then `pip install -r
  requirements.txt` (or `pip install .`), as the project's user in the build sandbox
  (ADR 0042) with pip's cache in the project's home. When the requirements name no app
  server, a pinned Gunicorn (27.0.1) or Uvicorn (0.58.0) is added and the build log says
  so.
- **Run.** The server binds to the copy's loopback port, with the same systemd service,
  user, sandbox and limits as Node apps. `PYTHONDONTWRITEBYTECODE` keeps the release
  read-only and `PYTHONUNBUFFERED` sends logs straight to the journal. Gunicorn starts 2
  workers; forwarded headers are trusted only from Caddy (127.0.0.1).
- **Workers and cron jobs** find `python`, `pip`, `celery` and other programs in the
  release's `.venv` first (for example `python manage.py migrate` as a cron job).

## Consequences

- Django, FastAPI and Flask apps run without Docker.
- The Python version is the distribution's; choosing one per project is left for later.
- Packages that need compiling (no wheel for that Python) need build tools on the server,
  or Docker. Django's static files are not collected or served by Caddy yet: use
  WhiteNoise, or Docker.
