"""The connector end to end: server.py started by main() as on the Pi, with the real API client
talking to a stub backend over HTTP. Over http: smoke.py's OAuth sign-in, then MCP tool calls
with the bearer token, which reach the backend as the agent client with the backend's token
(never the OAuth one), and no secret in any log line. Over stdio: no auth, same backend calls.
Run from tools/nexus-mcp: venv/bin/python -m unittest discover -s tests"""

import asyncio
import json
import logging
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx2  # noqa: E402
from mcp import ClientSession, StdioServerParameters  # noqa: E402
from mcp.client.stdio import stdio_client  # noqa: E402
from mcp.client.streamable_http import streamable_http_client  # noqa: E402
from test_http import LIST_TOOLS, LOCAL, MCP_HEADERS, PUBLIC, QuietTestCase  # noqa: E402
from test_oauth import PASSPHRASE, PASSPHRASE_HASH, WRONG  # noqa: E402

import oauth  # noqa: E402
import smoke  # noqa: E402
from server import main  # noqa: E402

BACKEND_TOKEN = "backend-secret-token-0123456789"
HERE = Path(__file__).resolve().parents[1]


class StubBackend:
    """The few Nexus API routes the tests call, on an ephemeral localhost port, recording each
    request's method, path and headers."""

    def __init__(self):
        self.requests: list[tuple[str, str, dict[str, str]]] = []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def _reply(self, status: int, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _handle(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                stub.requests.append((self.command, self.path, {k.lower(): v for k, v in self.headers.items()}))
                if self.headers.get("Authorization") != f"Bearer {BACKEND_TOKEN}":
                    return self._reply(401, {"error": "unauthorized"})
                match self.command, self.path:
                    case "GET", "/api/v1/projects":
                        return self._reply(200, [{"id": "p1", "title": "Nexus", "status": "active"}])
                    case "POST", "/api/v1/tasks":
                        return self._reply(201, {"id": "t1", "status": "todo", **body})
                    case _:
                        return self._reply(404, {"error": "task nope not found"})

            do_GET = do_POST = do_PUT = _handle

            def log_message(self, *args):  # keep the stub quiet
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class ConnectorCase(QuietTestCase):
    def setUp(self):
        super().setUp()
        self.backend = StubBackend()
        self.addCleanup(self.backend.close)
        self.env = {"NEXUS_API_URL": self.backend.url, "NEXUS_API_TOKEN": BACKEND_TOKEN}


class HttpConnectorTest(ConnectorCase):
    """main() on the public host, its uvicorn.run caught; the app driven in-process."""

    def setUp(self):
        super().setUp()
        self.start()

    def start(self):
        """Starts the server as on the Pi: main() with the environment ./serve gives it."""
        tmp = Path(tempfile.mkdtemp())
        env = {**self.env, "NEXUS_MCP_TRANSPORT": "http", "NEXUS_MCP_PUBLIC_HOST": PUBLIC,
               "NEXUS_MCP_OWNER_PASSPHRASE_HASH": PASSPHRASE_HASH, "NEXUS_MCP_DB": str(tmp / "auth.db")}  # fmt: skip
        stores: list[oauth.Store] = []

        def store(path, real=oauth.Store):  # main()'s store, kept to close it
            stores.append(real(path))
            return stores[-1]

        with mock.patch("uvicorn.run") as serve, mock.patch.object(oauth, "Store", side_effect=store):
            main(env)
        self.addCleanup(stores[0].close)
        self.app = serve.call_args.args[0]

    def serve(self, flow):
        """Runs flow() with the app's lifespan (the MCP session manager) running, as uvicorn would."""

        async def serving():
            async with self.app.router.lifespan_context(self.app):
                return await flow()

        return asyncio.run(serving())

    def client(self, token: str | None = None) -> httpx2.AsyncClient:
        headers = {"authorization": f"Bearer {token}"} if token else None
        return httpx2.AsyncClient(transport=httpx2.ASGITransport(app=self.app), base_url=LOCAL, headers=headers)

    async def sign_in(self, http, passphrase=PASSPHRASE) -> dict:
        res = await http.post("/mcp", headers=MCP_HEADERS, json=LIST_TOOLS)
        self.assertEqual(res.status_code, 401)
        metadata_url = smoke.resource_metadata_url(res)
        # NEXUS_MCP_PUBLIC_PORT unset: Funnel on 443, so no port in the URLs Claude is sent to
        self.assertEqual(metadata_url, f"https://{PUBLIC}/.well-known/oauth-protected-resource/mcp")
        return await smoke.sign_in(http, metadata_url, passphrase)

    async def tool_calls(self, token: str) -> dict:
        """Calls a read, a write and a failing tool with the MCP SDK's client and the bearer token."""
        async with (
            self.client(token) as http,
            streamable_http_client(f"{LOCAL}/mcp", http_client=http) as (read, write),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            return {
                "tools": len((await session.list_tools()).tools),
                "read": await session.call_tool("list_projects", {}),
                "write": await session.call_tool("create_task", {"title": "Via the connector", "project_id": "p1"}),
                "missing": await session.call_tool("get_task", {"task_id": "nope"}),
            }

    def test_tool_calls_reach_the_backend_as_the_agent_client(self):
        async def flow():
            async with self.client() as http:
                grant = await self.sign_in(http)
            with self.assertLogs("nexus-mcp", "INFO") as logs:
                results = await self.tool_calls(grant["access_token"])
            return grant, results, logs.output

        grant, results, logs = self.serve(flow)
        self.assertEqual(results["tools"], 14)
        self.assertEqual(results["read"].structured_content["result"][0]["id"], "p1")
        self.assertEqual(results["write"].structured_content["title"], "Via the connector")
        self.assertTrue(results["missing"].is_error)
        self.assertIn("Nexus API 404: task nope not found", results["missing"].content[0].text)

        calls = [("GET", "/api/v1/projects"), ("POST", "/api/v1/tasks"), ("GET", "/api/v1/tasks/nope")]
        self.assertEqual([(method, path) for method, path, _ in self.backend.requests], calls)
        for _, _, headers in self.backend.requests:
            self.assertEqual(headers["x-nexus-client"], "agent")  # stamped like Claude Code's writes
            self.assertEqual(headers["authorization"], f"Bearer {BACKEND_TOKEN}")  # the backend's token...
            self.assertNotIn(grant["access_token"], json.dumps(headers))  # ...never the connector's
        client = grant["client_id"]
        self.assertEqual(logs, [f"INFO:nexus-mcp:tool={name} client={client} status={status}"
                                for name, status in (("list_projects", "ok"), ("create_task", "ok"),
                                                     ("get_task", "error"))])  # fmt: skip

    def test_revoked_token_stops_working(self):
        async def flow():
            async with self.client() as http:
                grant = await self.sign_in(http)
                headers = {**MCP_HEADERS, "authorization": f"Bearer {grant['access_token']}"}
                works = await http.post("/mcp", headers=headers, json=LIST_TOOLS)
                self.assertTrue(await smoke.revoke(http, grant, f"{LOCAL}/mcp"))
                refused = await http.post("/mcp", headers=headers, json=LIST_TOOLS)
            return works, refused

        works, refused = self.serve(flow)
        self.assertEqual((works.status_code, refused.status_code), (200, 401))
        self.assertIn('error="invalid_token"', refused.headers["www-authenticate"])
        self.assertEqual(self.backend.requests, [])

    def test_wrong_passphrase_fails_the_sign_in(self):
        async def flow():
            async with self.client() as http:
                with self.assertLogs("nexus-mcp", "WARNING"), self.assertRaises(smoke.SignInError) as raised:
                    await self.sign_in(http, WRONG)
            return str(raised.exception)

        message = self.serve(flow)
        self.assertEqual(message, "consent: HTTP 401 wrong passphrase")

    def test_secrets_never_reach_the_logs(self):
        """Startup and a whole session (wrong passphrase, sign-in, tool calls including a backend
        error, refresh, revocation) with every server-side logger at DEBUG. (The code, PKCE verifier
        and consent nonce, which smoke.sign_in keeps to itself, are test_oauth's SecretsTest.)"""
        for name in ("mcp", "nexus-mcp", "uvicorn", "starlette"):
            logger = logging.getLogger(name)
            self.addCleanup(logger.setLevel, logger.level)
            logger.setLevel(logging.DEBUG)

        async def flow():
            async with self.client() as http:
                with self.assertRaises(smoke.SignInError):
                    await self.sign_in(http, WRONG)
                grant = await self.sign_in(http)
            results = await self.tool_calls(grant["access_token"])
            async with self.client() as http:
                fresh = await http.post("/token", data={"grant_type": "refresh_token", "client_id": grant["client_id"],
                                                        "refresh_token": grant["refresh_token"]})  # fmt: skip
                self.assertEqual(fresh.status_code, 200, fresh.text)
                fresh = {**grant, **fresh.json()}
                self.assertTrue(await smoke.revoke(http, fresh, f"{LOCAL}/mcp"))
            return grant, fresh, results

        with self.assertLogs(None, "DEBUG") as logs:
            self.start()  # again, to see its startup lines too
            logging.getLogger("mcp").setLevel(logging.DEBUG)  # main() raises it to WARNING
            grant, fresh, results = self.serve(flow)
        text = "\n".join(line for line in logs.output if not line.startswith(("DEBUG:httpx2", "INFO:httpx2")))
        self.assertIn("OAuth on: issuer", text)
        self.assertIn("tool=get_task", text)
        secrets_ = [PASSPHRASE, WRONG, PASSPHRASE_HASH, BACKEND_TOKEN, grant["access_token"], grant["refresh_token"],
                    fresh["access_token"], fresh["refresh_token"]]  # fmt: skip
        for secret in secrets_:
            self.assertNotIn(secret, text)
        replies = json.dumps([r.model_dump(mode="json") for r in results.values() if not isinstance(r, int)])
        self.assertNotIn(BACKEND_TOKEN, replies)


class StdioUnchangedTest(ConnectorCase):
    """stdio, as .mcp.json starts it for Claude Code: no OAuth settings needed (http ones are
    ignored), no token asked of the client, the same backend calls."""

    def test_stdio_serves_without_auth(self):
        env = {**self.env, "NEXUS_MCP_PUBLIC_HOST": PUBLIC, "NEXUS_MCP_PORT": "1"}  # http settings: ignored
        params = StdioServerParameters(command=sys.executable, args=[str(HERE / "server.py")], env=env, cwd=HERE)

        async def flow():
            async with (
                stdio_client(params) as (read, write),
                ClientSession(read, write) as session,
            ):
                await session.initialize()
                return len((await session.list_tools()).tools), await session.call_tool("list_projects", {})

        count, result = asyncio.run(flow())
        self.assertEqual(count, 14)
        self.assertFalse(result.is_error, result.content)
        [(method, path, headers)] = self.backend.requests
        self.assertEqual((method, path, headers["x-nexus-client"]), ("GET", "/api/v1/projects", "agent"))
        self.assertEqual(headers["authorization"], f"Bearer {BACKEND_TOKEN}")


if __name__ == "__main__":
    unittest.main()
