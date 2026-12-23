"""The real Flask app on an in-memory FakeSupabase, for the UI suite (tools/ui-suite).

Run: python tests/ui_server.py <port>

It can't reach a real database: `app.extensions.supabase` is replaced before anything
imports it, so no Supabase client is ever built, and backend/.env is never read.

POST /__test__/reset empties every table. Only this server has the route, so a suite that
calls it first can't run against a real backend."""

import logging
import os
import sys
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

from app import create_app  # noqa: E402
from app.extensions.cache import cache  # noqa: E402


def create_ui_app():
    app = create_app()

    @app.post("/__test__/reset")
    def reset():
        for rows in fake.tables.values():
            rows.clear()
        cache.clear()
        return {}

    return app


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.WARNING)  # errors, not every request
    # One request at a time: the fake has no locks.
    create_ui_app().run(host="127.0.0.1", port=int(sys.argv[1]), threaded=False, load_dotenv=False)
