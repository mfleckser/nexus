"""Start a server the way the Pi does (its ./serve, from its venv) and check that it answers.

    python3 tools/ci/boot_check.py backend|mcp [--port N]

Uses made-up credentials and an address nothing listens on as the database, so the
backend's health check may say 503 (and log the failed query); exiting, hanging or any
other answer fails. tools/nexus-mcp/serve needs bash 4.2+, which macOS doesn't ship.
"""

import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
START_TIMEOUT = 60  # seconds until the server must accept connections
REQUEST_TIMEOUT = 15
STOP_TIMEOUT = 15
NOWHERE = "http://127.0.0.1:9"  # refuses connections at once


def backend_env(port: int) -> dict[str, str]:
    return {
        "NEXUS_PORT": str(port),
        "SUPABASE_URL": NOWHERE,
        "SUPABASE_KEY": "dummy",
        "NEXUS_API_TOKEN": "dummy",
    }


def mcp_env(port: int, folder: Path, scratch: str) -> dict[str, str]:
    hash_code = (
        "from argon2 import PasswordHasher; print(PasswordHasher().hash('dummy'))"
    )
    passphrase_hash = subprocess.check_output(
        [folder / "venv/bin/python", "-c", hash_code], text=True
    )
    return {
        "NEXUS_MCP_PORT": str(port),
        "NEXUS_MCP_PUBLIC_HOST": "pi.example.ts.net",
        "NEXUS_MCP_OWNER_PASSPHRASE_HASH": passphrase_hash.strip(),
        "NEXUS_MCP_DB": f"{scratch}/auth.db",
        "NEXUS_API_URL": NOWHERE,
        "NEXUS_API_TOKEN": "dummy",
    }


# Folder, then (method, path, accepted statuses, key the JSON answer must have).
SERVERS = {
    "backend": (
        "backend",
        5001,
        [
            ("GET", "/api/v1/health", (200, 503), "status"),
            ("GET", "/api/v1/tasks", (401,), "error"),  # no token
        ],
    ),
    "mcp": (
        "tools/nexus-mcp",
        5002,
        [
            ("GET", "/healthz", (200,), "ok"),
            ("POST", "/mcp", (401,), "error"),  # no access token
        ],
    ),
}


def wait_until_listening(server: subprocess.Popen, port: int) -> None:
    deadline = time.monotonic() + START_TIMEOUT
    while time.monotonic() < deadline:
        if server.poll() is not None:
            sys.exit(f"FAIL: the server exited with code {server.returncode}")
        try:
            socket.create_connection(("127.0.0.1", port), timeout=1).close()
            return
        except OSError:
            time.sleep(0.2)
    sys.exit(f"FAIL: nothing listening on port {port} after {START_TIMEOUT}s")


def check(port: int, method: str, path: str, statuses: tuple, key: str) -> None:
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method=method)
    try:
        try:
            response = urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT)
        except urllib.error.HTTPError as e:
            response = e
        with response:
            status, body = response.status, response.read().decode(errors="replace")
    except OSError as e:
        sys.exit(f"FAIL: {method} {path}: {e}")
    try:
        answer = json.loads(body)
    except ValueError:
        answer = None
    if status not in statuses or not isinstance(answer, dict) or not answer.get(key):
        sys.exit(f"FAIL: {method} {path}: {status} {body[:300]}")
    print(f"ok: {method} {path}: {status} {body.strip()}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("server", choices=SERVERS)
    parser.add_argument("--port", type=int, help="default: the one the Pi uses")
    args = parser.parse_args()
    folder, default_port, checks = SERVERS[args.server]
    folder = REPO / folder
    port = args.port or default_port

    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            sys.exit(f"FAIL: port {port} is taken, so this would check another server")

    with tempfile.TemporaryDirectory() as scratch:
        if args.server == "backend":
            env = backend_env(port)
        else:
            env = mcp_env(port, folder, scratch)
        server = subprocess.Popen(
            [folder / "serve"], env={**os.environ, **env}, start_new_session=True
        )
        try:
            wait_until_listening(server, port)
            for method, path, statuses, key in checks:
                check(port, method, path, statuses, key)
        finally:
            server.terminate()
            try:
                server.wait(STOP_TIMEOUT)
            except subprocess.TimeoutExpired:
                os.killpg(server.pid, signal.SIGKILL)  # gunicorn's worker too
    print(f"{args.server} boots")


if __name__ == "__main__":
    main()
