"""http mode: transport choice, startup guards, /healthz, the Host/Origin check, and the
tools over streamable HTTP (in-process, against the fake API). Run from tools/nexus-mcp:
venv/bin/python -m unittest discover -s tests"""

import contextlib
import logging
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx2  # noqa: E402
from mcp import ClientSession  # noqa: E402
from mcp.client.streamable_http import streamable_http_client  # noqa: E402
from mcp.server.mcpserver import MCPServer  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
from test_server import FakeApi  # noqa: E402

import server  # noqa: E402
from server import HttpSettings, build_http_app, load_transport, main, transport_security  # noqa: E402

PUBLIC = "pi.tailnet.ts.net"
LOCAL = "http://127.0.0.1:5002"
MCP_HEADERS = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
LIST_TOOLS = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
API_ENV = {"NEXUS_API_URL": "http://127.0.0.1:5055", "NEXUS_API_TOKEN": "secret-token"}


class QuietTestCase(unittest.TestCase):
    """Keeps the SDK's, the HTTP client's and the per-call INFO lines out of the test output (main() also
    raises the SDK's level), restoring the levels afterwards."""

    def setUp(self):
        for name in ("mcp", "httpx2", "nexus-mcp"):
            logger = logging.getLogger(name)
            self.addCleanup(logger.setLevel, logger.level)
            logger.setLevel(logging.WARNING)


class TransportChoiceTest(unittest.TestCase):
    def test_load_transport(self):
        self.assertEqual(load_transport({}), "stdio")
        self.assertEqual(load_transport({"NEXUS_MCP_TRANSPORT": ""}), "stdio")
        self.assertEqual(load_transport({"NEXUS_MCP_TRANSPORT": "stdio"}), "stdio")
        self.assertEqual(load_transport({"NEXUS_MCP_TRANSPORT": " HTTP "}), "http")
        with self.assertRaisesRegex(SystemExit, "stdio or http"):
            load_transport({"NEXUS_MCP_TRANSPORT": "sse"})

    def test_http_settings(self):
        self.assertEqual(HttpSettings.from_env({}), HttpSettings(port=5002, public_host=None, public_port=443))
        got = HttpSettings.from_env(
            {
                "NEXUS_MCP_PORT": "5065",
                "NEXUS_MCP_PUBLIC_HOST": " Pi.Tailnet.ts.net ",
                "NEXUS_MCP_PUBLIC_PORT": " 8443 ",
                "NEXUS_MCP_ALLOW_UNAUTHENTICATED": "1",
            }
        )
        self.assertEqual(got, HttpSettings(port=5065, public_host=PUBLIC, public_port=8443, allow_unauthenticated=True))
        self.assertFalse(HttpSettings.from_env({"NEXUS_MCP_ALLOW_UNAUTHENTICATED": "true"}).allow_unauthenticated)
        for name in ("NEXUS_MCP_PORT", "NEXUS_MCP_PUBLIC_PORT"):
            for port in ("0", "65536", "http", "-1", "443.0", "²"):
                with self.assertRaisesRegex(SystemExit, f"^{name} must be a port number \\(1-65535\\)"):
                    HttpSettings.from_env({name: port})
        for host in ("https://pi.tailnet.ts.net", "pi.tailnet.ts.net:443", "pi.tailnet.ts.net/mcp", "a..b"):
            with self.assertRaisesRegex(SystemExit, "NEXUS_MCP_PUBLIC_HOST"):
                HttpSettings.from_env({"NEXUS_MCP_PUBLIC_HOST": host})

    def test_public_base_url(self):
        self.assertIsNone(HttpSettings().public_base_url)
        self.assertIsNone(HttpSettings(public_port=8443).public_base_url)
        self.assertEqual(HttpSettings(public_host=PUBLIC).public_base_url, f"https://{PUBLIC}")
        self.assertEqual(HttpSettings(public_host=PUBLIC, public_port=443).public_base_url, f"https://{PUBLIC}")
        self.assertEqual(HttpSettings(public_host=PUBLIC, public_port=8443).public_base_url, f"https://{PUBLIC}:8443")
        env = {"NEXUS_MCP_PUBLIC_HOST": PUBLIC, "NEXUS_MCP_PUBLIC_PORT": "10000"}
        self.assertEqual(HttpSettings.from_env(env).public_base_url, f"https://{PUBLIC}:10000")

    def test_transport_security(self):
        local = transport_security(HttpSettings())
        self.assertTrue(local.enable_dns_rebinding_protection)
        self.assertIn("127.0.0.1:*", local.allowed_hosts)
        self.assertFalse(any("ts.net" in h for h in local.allowed_hosts + local.allowed_origins))
        public = transport_security(HttpSettings(public_host=PUBLIC))
        self.assertEqual([h for h in public.allowed_hosts if PUBLIC in h], [PUBLIC, f"{PUBLIC}:443"])
        self.assertEqual(
            [o for o in public.allowed_origins if PUBLIC in o], [f"https://{PUBLIC}", f"https://{PUBLIC}:443"]
        )
        self.assertIn("localhost:*", public.allowed_hosts)
        custom = transport_security(HttpSettings(public_host=PUBLIC, public_port=8443))
        self.assertEqual([h for h in custom.allowed_hosts if PUBLIC in h], [PUBLIC, f"{PUBLIC}:8443"])
        self.assertEqual(
            [o for o in custom.allowed_origins if PUBLIC in o], [f"https://{PUBLIC}", f"https://{PUBLIC}:8443"]
        )
        self.assertEqual(custom.allowed_hosts[: len(local.allowed_hosts)], local.allowed_hosts)
        self.assertEqual(custom.allowed_origins[: len(local.allowed_origins)], local.allowed_origins)


class MainTest(QuietTestCase):
    def test_stdio_is_the_default(self):
        with mock.patch.object(MCPServer, "run") as run, mock.patch("uvicorn.run") as serve:
            main(dict(API_ENV))
        run.assert_called_once_with()
        serve.assert_not_called()

    def test_http_refuses_to_start_without_the_dev_escape_hatch(self):
        with mock.patch("uvicorn.run") as serve, self.assertRaisesRegex(SystemExit, "NEXUS_MCP_ALLOW_UNAUTHENTICATED"):
            main({**API_ENV, "NEXUS_MCP_TRANSPORT": "http"})
        serve.assert_not_called()

    def test_unauthenticated_http_refuses_a_public_host(self):
        env = {**API_ENV, "NEXUS_MCP_TRANSPORT": "http", "NEXUS_MCP_ALLOW_UNAUTHENTICATED": "1"}
        with mock.patch("uvicorn.run") as serve, self.assertRaisesRegex(SystemExit, "local testing only"):
            main({**env, "NEXUS_MCP_PUBLIC_HOST": PUBLIC})
        serve.assert_not_called()

    def test_http_binds_localhost_on_the_configured_port(self):
        env = {**API_ENV, "NEXUS_MCP_TRANSPORT": "http", "NEXUS_MCP_ALLOW_UNAUTHENTICATED": "1"}
        for extra, port in (({}, 5002), ({"NEXUS_MCP_PORT": "5065"}, 5065)):
            with mock.patch("uvicorn.run") as serve:
                main({**env, **extra})
            serve.assert_called_once()
            self.assertEqual(serve.call_args.kwargs["host"], "127.0.0.1")
            self.assertEqual(serve.call_args.kwargs["port"], port)
            self.assertFalse(serve.call_args.kwargs["access_log"])


class HttpAppTest(QuietTestCase):
    def client(self, settings: HttpSettings | None = None):
        return TestClient(build_http_app(FakeApi(), settings or HttpSettings(public_host=PUBLIC)), base_url=LOCAL)

    def test_healthz(self):
        with self.client() as c:
            res = c.get("/healthz")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"ok": True})

    def test_host_check(self):
        with self.client() as c:
            self.assertEqual(c.post("/mcp", headers=MCP_HEADERS, json=LIST_TOOLS).status_code, 200)
            for host in (PUBLIC, f"{PUBLIC}:443", "localhost:5002"):
                res = c.post("/mcp", headers={**MCP_HEADERS, "host": host}, json=LIST_TOOLS)
                self.assertEqual(res.status_code, 200, host)
            for host in ("evil.example.com", f"{PUBLIC}:8443", f"{PUBLIC}.evil.example.com"):
                res = c.post("/mcp", headers={**MCP_HEADERS, "host": host}, json=LIST_TOOLS)
                self.assertEqual(res.status_code, 421, host)

    def test_host_check_on_a_custom_public_port(self):
        with self.client(HttpSettings(public_host=PUBLIC, public_port=8443)) as c:
            for host in (PUBLIC, f"{PUBLIC}:8443"):
                res = c.post("/mcp", headers={**MCP_HEADERS, "host": host}, json=LIST_TOOLS)
                self.assertEqual(res.status_code, 200, host)
            res = c.post("/mcp", headers={**MCP_HEADERS, "host": f"{PUBLIC}:443"}, json=LIST_TOOLS)
            self.assertEqual(res.status_code, 421)

    def test_public_host_needs_configuring(self):
        with self.client(HttpSettings()) as c:
            res = c.post("/mcp", headers={**MCP_HEADERS, "host": PUBLIC}, json=LIST_TOOLS)
        self.assertEqual(res.status_code, 421)

    def test_origin_check(self):
        with self.client() as c:
            for origin in (f"https://{PUBLIC}", f"https://{PUBLIC}:443", "http://localhost:6274"):
                res = c.post("/mcp", headers={**MCP_HEADERS, "origin": origin}, json=LIST_TOOLS)
                self.assertEqual(res.status_code, 200, origin)
            for origin in ("https://evil.example.com", f"https://{PUBLIC}:8443", f"http://{PUBLIC}"):
                res = c.post("/mcp", headers={**MCP_HEADERS, "origin": origin}, json=LIST_TOOLS)
                self.assertEqual(res.status_code, 403, origin)

    def test_stateless_json_responses(self):
        with self.client() as c:
            res = c.post("/mcp", headers=MCP_HEADERS, json=LIST_TOOLS)
        self.assertEqual(res.headers["content-type"], "application/json")
        self.assertNotIn("mcp-session-id", res.headers)
        self.assertEqual(len(res.json()["result"]["tools"]), 14)


@contextlib.asynccontextmanager
async def http_session(api):
    """An MCP client session talking to the http app in-process (lifespan run by hand,
    since httpx's ASGI transport doesn't run it)."""
    app = build_http_app(api, HttpSettings())
    async with (
        app.router.lifespan_context(app),
        httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url=LOCAL) as http,
        streamable_http_client(f"{LOCAL}/mcp", http_client=http) as (read, write),
        ClientSession(read, write) as session,
    ):
        await session.initialize()
        yield session


class HttpToolsTest(unittest.IsolatedAsyncioTestCase, QuietTestCase):
    async def test_every_tool_lists_and_calls_over_http(self):
        api = FakeApi()
        async with http_session(api) as session:
            listed = {t.name for t in (await session.list_tools()).tools}
            self.assertEqual(listed, {t.name for t in await server.build_server(api).list_tools()})
            self.assertEqual(len(listed), 14)

            called: set[str] = set()

            async def call(tool, **args):
                result = await session.call_tool(tool, args)
                self.assertFalse(result.is_error, f"{tool}: {result.content}")
                called.add(tool)
                data = result.structured_content
                return data["result"] if set(data) == {"result"} else data

            self.assertEqual((await call("list_projects"))[0]["id"], "p1")
            self.assertEqual((await call("get_project", project_id="p1"))["notes"], "project notes")
            fid = (await call("create_feature", project_id="p1", name="HTTP"))["id"]
            self.assertEqual([f["id"] for f in await call("list_features", project_id="p1")], [fid])
            await call("update_feature", feature_id=fid, notes="first")
            await call("append_feature_notes", feature_id=fid, text="second")
            tid = (await call("create_task", title="Over HTTP", feature_id=fid))["id"]
            self.assertEqual((await call("update_task", task_id=tid, status="active"))["status"], "active")
            self.assertEqual((await call("get_task", task_id=tid))["project_id"], "p1")
            self.assertEqual(len(await call("list_tasks", status=["active"])), 1)
            feature = await call("get_feature", feature_id=fid)
            self.assertEqual((feature["notes"], [t["id"] for t in feature["tasks"]]), ("first\n\nsecond", [tid]))
            start, end = "2026-11-20T09:00:00+00:00", "2026-11-20T10:00:00+00:00"
            eid = (await call("create_event", title="Standup", start_at=start, end_at=end))["id"]
            await call("update_event", event_id=eid, title="Standup (moved)")
            events = await call("list_events", start="2026-11-20T00:00:00+00:00", end="2026-11-21T00:00:00+00:00")
            self.assertEqual([e["title"] for e in events], ["Standup (moved)"])

            self.assertEqual(called, listed)
            # writes reach the API as the agent client would make them
            self.assertIn(("PUT", f"/tasks/{tid}", {"status": "active"}, None), api.calls)

    async def test_tool_errors_reach_the_client_and_logs_stay_lean(self):
        with self.assertLogs("nexus-mcp", "INFO") as logs:
            async with http_session(FakeApi()) as session:
                missing = await session.call_tool("get_task", {"task_id": "nope"})
                ok = await session.call_tool("list_projects", {})
        self.assertTrue(missing.is_error)
        self.assertIn("404", missing.content[0].text)
        self.assertFalse(ok.is_error)
        self.assertEqual(
            logs.output,
            [
                "INFO:nexus-mcp:tool=get_task client=- status=error",
                "INFO:nexus-mcp:tool=list_projects client=- status=ok",
            ],
        )


if __name__ == "__main__":
    unittest.main()
