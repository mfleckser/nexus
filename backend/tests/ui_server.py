"""The real Flask app on an in-memory FakeSupabase, for the UI suite (tools/ui-suite).

Run: python tests/ui_server.py <port> [<folder>]

With a folder, it also serves the files in it at /, as `tailscale serve` does for the phone app.

It can't reach a real database: `app.extensions.supabase` is replaced before anything
imports it, so no Supabase client is ever built, and backend/.env is never read.

Only this server has the /__test__ routes, so a suite that calls reset first can't run
against a real backend:

  POST   /__test__/reset   empties every table and clears the faults
  POST   /__test__/faults  makes the app's requests go wrong until cleared (see Fault)
  DELETE /__test__/faults  clears the faults; writes they held go through"""

import logging
import os
import socket
import sys
import threading
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

import dotenv

dotenv.load_dotenv = lambda *args, **kwargs: False  # before app.config, which calls it on import

TOKEN = "ui-suite-token"  # as in tools/ui-suite/backend.ts
os.environ["NEXUS_API_TOKEN"] = TOKEN
for name in ("SUPABASE_URL", "SUPABASE_KEY", "NEXUS_TRUSTED_HOSTS", "NEXUS_DEBUG"):
    os.environ.pop(name, None)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fake_supabase import FakeSupabase  # noqa: E402

fake = FakeSupabase()
extension = ModuleType("app.extensions.supabase")
extension.supabase = fake
sys.modules[extension.__name__] = extension

from flask import request  # noqa: E402
from werkzeug.exceptions import BadGateway  # noqa: E402
from werkzeug.middleware.shared_data import SharedDataMiddleware  # noqa: E402

from app import create_app  # noqa: E402
from app.extensions.cache import cache  # noqa: E402


@dataclass
class Fault:
    """What goes wrong, for which requests. The JSON body of POST /__test__/faults."""

    # "error": the database fails the request's writes, so the API answers 500.
    # "unreachable": the connection drops before the app sees the request.
    # "bad_gateway": answers 502, as `tailscale serve` does while the backend is down.
    # "hold": the request waits, before the app sees it, until the faults are cleared.
    kind: str
    # Only requests on this table's routes; an occurrence of a series is an event. None: any.
    table: str | None = None
    # How many requests, the next ones first. None: every one.
    times: int | None = None
    # Reads too, not just writes. Pointless for "error", which only fails writes.
    reads: bool = False

    def __post_init__(self):
        if self.kind not in ("error", "unreachable", "bad_gateway", "hold") or self.table not in (None, *fake.tables):
            raise ValueError(f"unknown kind or table in {self}")

    def matches(self, method: str, path: str) -> bool:
        table = next((part for part in reversed(path.split("/")) if part in fake.tables), None)
        write = method in ("POST", "PUT", "DELETE")
        return (write or self.reads) and self.table in (None, table) and self.times != 0


class FaultyApp:
    """The app, one request at a time (the fake has no locks), with faults in front."""

    def __init__(self, app):
        self.app = app
        self.faults: list[Fault] = []
        self.turn = threading.Condition()
        self.clears = self.resets = 0

    def __call__(self, environ, start_response):
        with self.turn:
            kind = self._fault_for(environ)
            if kind == "hold":
                clears, resets = self.clears, self.resets
                self.turn.wait_for(lambda: self.clears > clears)  # lets other requests run
                if self.resets != resets:
                    kind = "unreachable"  # its test is over: it mustn't write into the next one's data
            if kind == "unreachable":
                environ["wsgi.input"].read(int(environ.get("CONTENT_LENGTH") or 0))  # or it's read as a request
                with suppress(OSError):  # the client may be gone
                    environ["werkzeug.socket"].shutdown(socket.SHUT_RDWR)
                raise ConnectionResetError  # werkzeug's word for "no response"
            if kind == "bad_gateway":
                return BadGateway()(environ, start_response)
            fake.fail_on = "write" if kind == "error" else None
            try:
                return self.app(environ, start_response)
            finally:
                fake.fail_on = None

    def _fault_for(self, environ) -> str | None:
        path = environ["PATH_INFO"]
        # "agent" is the suite's own client: it can still read and write.
        if path.startswith("/__test__/") or environ.get("HTTP_X_NEXUS_CLIENT") == "agent":
            return None
        fault = next((f for f in self.faults if f.matches(environ["REQUEST_METHOD"], path)), None)
        if fault and fault.times is not None:
            fault.times -= 1
        return fault and fault.kind

    def clear(self):
        self.faults.clear()
        self.clears += 1
        self.turn.notify_all()


def serve_files(app, folder: str):
    """`app`, with the files in `folder` in front of it."""
    files = SharedDataMiddleware(app, {"/": folder}, cache=False)

    def serve(environ, start_response):
        if environ["PATH_INFO"] == "/":
            environ["PATH_INFO"] = "/index.html"
        return files(environ, start_response)

    return serve


def create_ui_app(folder: str | None = None):
    app = create_app()
    if folder:
        app.wsgi_app = serve_files(app.wsgi_app, folder)
    app.wsgi_app = faulty = FaultyApp(app.wsgi_app)

    @app.post("/__test__/reset")
    def reset():
        faulty.resets += 1
        faulty.clear()
        for rows in fake.tables.values():
            rows.clear()
        cache.clear()
        return {}

    @app.post("/__test__/faults")
    def add_fault():
        faulty.faults.append(Fault(**request.get_json()))
        return {}

    @app.delete("/__test__/faults")
    def clear_faults():
        faulty.clear()
        return {}

    # An injected failure isn't worth a traceback in the suite's output.
    app.logger.addFilter(lambda record: "simulated DB failure" not in str(record.exc_info and record.exc_info[1]))
    return app


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.WARNING)  # errors, not every request
    # Threaded for held requests; FaultyApp still runs them one at a time.
    port, *folder = sys.argv[1:]
    create_ui_app(*folder).run(host="127.0.0.1", port=int(port), threaded=True, load_dotenv=False)
