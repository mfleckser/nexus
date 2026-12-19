"""Live smoke test: drives every tool against a real backend, through server.py over stdio (as
Claude Code runs it) or over http (as the Claude connector does). Writes only "ZZ test" rows and
deletes them afterwards.

    venv/bin/python smoke.py                         # stdio; backend from frontend/.env
    NEXUS_API_URL=http://127.0.0.1:5055 venv/bin/python smoke.py

http mode drives a running NEXUS_MCP_TRANSPORT=http server at its /mcp URL, and also checks
/healthz and that /mcp refuses a request without a valid token (401 with WWW-Authenticate). The
access token comes from NEXUS_MCP_ACCESS_TOKEN (e.g. copied from MCP Inspector), or --sign-in
runs the OAuth flow here: it asks for the owner passphrase, and revokes the tokens at the end.
Tokens are never printed.

    NEXUS_MCP_ACCESS_TOKEN=... venv/bin/python smoke.py --http http://127.0.0.1:5002/mcp
    venv/bin/python smoke.py --http http://localhost:5002/mcp --sign-in
    venv/bin/python smoke.py --http https://<pi>.<tailnet>.ts.net/mcp --sign-in  # via Funnel (443), as Claude

The connector's public URL has no port: Funnel serves it on 443 (NEXUS_MCP_PUBLIC_PORT), the only
port Claude connects to.

Setup and cleanup (the project and the rows the tools can't delete) go straight to the API, so
NEXUS_API_URL / NEXUS_API_TOKEN (or frontend/.env) must name the backend the server uses.
"""

import argparse
import base64
import contextlib
import getpass
import hashlib
import json
import logging
import os
import re
import secrets
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit

import anyio
import httpx2
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamable_http_client

from server import NexusApi, build_server, load_config

HERE = Path(__file__).resolve().parent
TIMEOUT = httpx2.Timeout(30, read=120)
MCP_HEADERS = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
PING = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
# --sign-in's redirect URI: a loopback URL (allowed for local clients) that's never opened, since
# the consent page's redirect is read here, not followed.
REDIRECT_URI = "http://localhost/nexus-smoke-callback"

Check = Callable[..., None]


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Live smoke test of the Nexus MCP tools (stdio by default).")
    parser.add_argument("--http", metavar="URL", help="test a running http server at this /mcp URL instead")
    parser.add_argument(
        "--sign-in",
        action="store_true",
        help="with --http: get a token through the OAuth flow (asks for the owner passphrase), revoked at the end",
    )
    args = parser.parse_args(argv)
    if args.sign_in and not args.http:
        parser.error("--sign-in needs --http")
    if args.http:
        url = urlsplit(args.http)
        if url.scheme not in ("http", "https") or not url.netloc:
            parser.error(f"--http needs a URL like http://127.0.0.1:5002/mcp, not {args.http!r}")
        if url.path in ("", "/"):
            args.http = args.http.rstrip("/") + "/mcp"
    return args


def origin(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def resource_metadata_url(res: httpx2.Response) -> str | None:
    """Where a 401 from /mcp says to start signing in (its WWW-Authenticate resource_metadata)."""
    found = re.search(r'resource_metadata="([^"]+)"', res.headers.get("www-authenticate", ""))
    return found.group(1) if found else None


async def check_http_endpoints(http: httpx2.AsyncClient, mcp_url: str, check: Check) -> str | None:
    """/healthz answers, and /mcp refuses a missing or made-up token. Returns the protected-resource
    metadata URL from the 401's WWW-Authenticate (where a client starts signing in)."""
    res = await http.get(f"{origin(mcp_url)}/healthz")
    check("healthz", res.status_code == 200 and res.text == '{"ok":true}', f"HTTP {res.status_code}")
    res = await http.post(mcp_url, headers=MCP_HEADERS, json=PING)
    metadata_url = resource_metadata_url(res)
    check(
        "no token: 401 with WWW-Authenticate", res.status_code == 401 and bool(metadata_url), f"HTTP {res.status_code}"
    )
    res = await http.post(mcp_url, headers={**MCP_HEADERS, "authorization": "Bearer not-a-token"}, json=PING)
    check("made-up token: 401", res.status_code == 401, f"HTTP {res.status_code}")
    return metadata_url


class SignInError(Exception):
    """A failed step of --sign-in (never carrying a token, code or the passphrase)."""


def _expect(res: httpx2.Response, status: int, step: str) -> httpx2.Response:
    if res.status_code != status:
        raise SignInError(f"{step}: HTTP {res.status_code}, expected {status}")
    return res


async def sign_in(http: httpx2.AsyncClient, metadata_url: str, passphrase: str) -> dict:
    """The OAuth flow a connector goes through, with the consent form filled in here: discovery,
    registration as a public client, /authorize with PKCE, the passphrase, /token. Returns the
    token response plus the client_id and revocation endpoint (for revoke)."""
    resource = _expect(await http.get(metadata_url), 200, "protected-resource metadata").json()
    issuer = resource["authorization_servers"][0].rstrip("/")
    server = _expect(await http.get(f"{issuer}/.well-known/oauth-authorization-server"), 200, "metadata").json()
    registration = {"client_name": "Nexus smoke test", "redirect_uris": [REDIRECT_URI],
                    "token_endpoint_auth_method": "none"}  # fmt: skip
    client = _expect(await http.post(server["registration_endpoint"], json=registration), 201, "register")
    client_id = client.json()["client_id"]

    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    state = secrets.token_urlsafe(16)
    params = {"response_type": "code", "client_id": client_id, "redirect_uri": REDIRECT_URI, "state": state,
              "code_challenge": challenge, "code_challenge_method": "S256",
              "resource": resource["resource"]}  # fmt: skip
    res = _expect(await http.get(server["authorization_endpoint"], params=params), 302, "authorize")
    consent_url = urljoin(server["authorization_endpoint"], res.headers["location"])
    nonce = parse_qs(urlsplit(consent_url).query).get("request", [""])[0]
    if not nonce or not consent_url.startswith(f"{issuer}/consent?"):
        raise SignInError("authorize: not sent to the consent page")
    res = await http.post(
        consent_url.split("?")[0], data={"request": nonce, "passphrase": passphrase, "action": "allow"}
    )
    if res.status_code != 303:
        reason = {401: "wrong passphrase", 429: "locked after wrong passphrases, or busy"}.get(res.status_code, "")
        raise SignInError(f"consent: HTTP {res.status_code} {reason}".rstrip())
    result = {k: v[0] for k, v in parse_qs(urlsplit(res.headers["location"]).query).items()}
    if result.get("state") != state or "code" not in result:
        raise SignInError(f"consent: no code ({result.get('error', 'state mismatch')})")
    grant = {"grant_type": "authorization_code", "code": result["code"], "code_verifier": verifier,
             "redirect_uri": REDIRECT_URI, "client_id": client_id, "resource": resource["resource"]}  # fmt: skip
    tokens = _expect(await http.post(server["token_endpoint"], data=grant), 200, "token").json()
    return {**tokens, "client_id": client_id, "revocation_endpoint": server.get("revocation_endpoint")}


async def revoke(http: httpx2.AsyncClient, grant: dict, mcp_url: str) -> bool:
    """Revokes a --sign-in's tokens (the refresh token takes its access tokens along). True once
    /mcp refuses the access token (/revoke itself answers 200 even for a token it doesn't know)."""
    if grant.get("revocation_endpoint"):
        data = {"token": grant["refresh_token"], "client_id": grant["client_id"]}
        await http.post(grant["revocation_endpoint"], data=data)
    headers = {**MCP_HEADERS, "authorization": f"Bearer {grant['access_token']}"}
    return (await http.post(mcp_url, headers=headers, json=PING)).status_code == 401


@contextlib.asynccontextmanager
async def open_session(mcp_url: str | None, token: str | None) -> AsyncIterator[ClientSession]:
    """An initialized MCP session: server.py spawned over stdio, or the http server at mcp_url."""
    if mcp_url:
        headers = {"authorization": f"Bearer {token}"}
        async with (
            httpx2.AsyncClient(headers=headers, timeout=TIMEOUT) as http,
            streamable_http_client(mcp_url, http_client=http) as (read, write),
            ClientSession(read, write) as session,
        ):
            await session.initialize()
            yield session
        return
    params = StdioServerParameters(command=sys.executable, args=[str(HERE / "server.py")], env=dict(os.environ))
    async with stdio_client(params) as (read, write), ClientSession(read, write) as session:
        await session.initialize()
        yield session


async def run_checks(session: ClientSession, api: NexusApi, project: dict, check: Check,
                     task_ids: list[str], event_ids: list[str]) -> None:  # fmt: skip
    """The tool checks, the same over either transport. Records what it creates for cleanup."""

    async def call(tool: str, **args):
        result = await session.call_tool(tool, args)
        text = result.content[0].text if result.content else ""
        if result.is_error:
            return None, text
        data = result.structured_content
        return (data["result"] if set(data) == {"result"} else data), text

    tools = {t.name for t in (await session.list_tools()).tools}
    expected = {t.name for t in await build_server(api).list_tools()}
    check("tools listed", tools == expected, str(sorted(tools ^ expected)))

    got, _ = await call("get_project", project_id=project["id"])
    check("get_project", got and got["title"] == "ZZ test MCP smoke")
    feature, _ = await call("create_feature", project_id=project["id"], name="ZZ smoke feature")
    fid = feature["id"]
    t1, _ = await call("create_task", title="ZZ smoke task 1", feature_id=fid)
    task_ids.append(t1["id"])
    t2, _ = await call("create_task", title="ZZ smoke task 2", feature_id=fid, description="d")
    task_ids.append(t2["id"])
    check("create_task fills project", t1["project_id"] == project["id"])

    blocked, _ = await call("update_task", task_id=t2["id"], status="blocked")
    check(
        "update_task ack",
        blocked and set(blocked) == {"id", "status", "updated_at"} and blocked["status"] == "blocked",
    )
    listed, _ = await call("list_tasks", feature_id=fid, status=["blocked"])
    check("list_tasks filter", [t["id"] for t in listed] == [t2["id"]])
    one, _ = await call("get_task", task_id=t1["id"])
    check("get_task", one and one["title"] == "ZZ smoke task 1")

    await call("append_feature_notes", feature_id=fid, text="## Decisions\n- smoke")
    noted, _ = await call("append_feature_notes", feature_id=fid, text="Result: ok")
    check("append_feature_notes ack", noted and set(noted) == {"id", "notes_updated_at"})
    full, _ = await call("get_feature", feature_id=fid)
    check("append_feature_notes", full["notes"] == "## Decisions\n- smoke\n\nResult: ok")
    check("get_feature tasks", sorted(t["id"] for t in full["tasks"]) == sorted(task_ids))
    features, _ = await call("list_features", project_id=project["id"])
    check("list_features", [f["name"] for f in features] == ["ZZ smoke feature"])

    _, error = await call("update_task", task_id=t1["id"], title="   ")
    check("API error surfaced", "Nexus API 400" in error, json.dumps(error))
    _, error = await call("get_task", task_id="00000000-0000-0000-0000-000000000000")
    check("404 surfaced", "Nexus API 404" in error, json.dumps(error))

    # Events, far in the future so they stay out of Mark's calendar views.
    window = {"start": "2031-03-03T00:00:00-05:00", "end": "2031-03-10T00:00:00-05:00"}
    plain, _ = await call("create_event", title="ZZ test smoke event", timezone="America/New_York",
                          start_at="2031-03-04T09:00:00-05:00", end_at="2031-03-04T10:00:00-05:00")  # fmt: skip
    event_ids.append(plain["id"])
    listed, _ = await call("list_events", **window)
    check("list_events", plain["id"] in [e["id"] for e in listed])
    ack, _ = await call("update_event", event_id=plain["id"], title="ZZ test smoke event 2",
                        start_at="2031-03-04T11:00:00-05:00", end_at="2031-03-04T12:00:00-05:00")  # fmt: skip
    check("update_event ack", ack and set(ack) == {"id", "updated_at"} and ack["id"] == plain["id"])
    got = next(e for e in (await call("list_events", **window))[0] if e["id"] == plain["id"])
    moved = got["title"] == "ZZ test smoke event 2" and got["start_at"].startswith("2031-03-04T16:00")
    check("update_event plain", moved, f"{got['title']} {got['start_at']}")
    _, error = await call("update_event", event_id=plain["id"], all_day=True)
    check("all-day 400 surfaced", "Nexus API 400" in error and "midnight" in error, json.dumps(error))

    series, _ = await call("create_event", title="ZZ test smoke series", timezone="America/New_York",
                           start_at="2031-03-04T08:00:00-05:00", end_at="2031-03-04T08:30:00-05:00",
                           rrule="FREQ=DAILY;COUNT=3")  # fmt: skip
    event_ids.append(series["id"])
    listed, _ = await call("list_events", **window)
    occurrences = [e for e in listed if e.get("recurring_event_id") == series["id"]]
    check("list_events expands series", len(occurrences) == 3, str(len(occurrences)))
    second = occurrences[1]
    target = {"recurring_event_id": series["id"], "original_start_at": second["original_start_at"]}
    _, error = await call("update_event", **target, title="ZZ test smoke moved")
    check("recurring edit needs scope", "needs scope" in error, json.dumps(error))
    ack, _ = await call("update_event", **target, scope="this", title="ZZ test smoke moved")
    check("update_event this ack", ack and set(ack) == {"id", "updated_at"})
    listed, _ = await call("list_events", **window)
    titles = [e["title"] for e in listed if e.get("recurring_event_id") == series["id"]]
    expected = ["ZZ test smoke series", "ZZ test smoke moved", "ZZ test smoke series"]
    check("update_event this", titles == expected, str(titles))


async def drive(mcp_url: str | None, token: str | None, check: Check) -> None:
    """Creates a ZZ test project, runs the tool checks over the session, and deletes what they made."""
    api = NexusApi(*load_config())  # setup/cleanup only: the tools have no project create/delete
    project = api.post("/projects", {"title": "ZZ test MCP smoke", "description": "", "type": "coding"})
    task_ids: list[str] = []
    event_ids: list[str] = []
    try:
        async with open_session(mcp_url, token) as session:
            await run_checks(session, api, project, check, task_ids, event_ids)
    finally:
        # Tasks first: deleting the project only nulls their project_id. Deleting a series
        # master also deletes its overrides.
        paths = [f"/tasks/{task_id}" for task_id in task_ids] + [f"/projects/{project['id']}"]
        for path in paths + [f"/events/{event_id}" for event_id in event_ids]:
            try:
                api.request("DELETE", path)
            except Exception as e:  # keep cleaning up; report what's left behind
                print(f"CLEANUP FAILED {path}: {e}")


async def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.getLogger("httpx2").setLevel(logging.WARNING)  # a line per request otherwise
    failures: list[str] = []

    def check(name: str, ok: bool, detail: str = ""):
        print(f"{'PASS' if ok else 'FAIL'} {name} {detail}".rstrip())
        if not ok:
            failures.append(name)

    grant: dict | None = None
    token = None
    if args.http:
        async with httpx2.AsyncClient(timeout=TIMEOUT) as http:
            metadata_url = await check_http_endpoints(http, args.http, check)
            if args.sign_in:
                if not metadata_url:
                    print("can't sign in: no resource_metadata in /mcp's 401")
                    return 1
                try:
                    grant = await sign_in(http, metadata_url, getpass.getpass("Owner passphrase: "))
                except SignInError as e:
                    print(f"FAIL sign-in: {e}")
                    return 1
                print("PASS sign-in")
                token = grant["access_token"]
            else:
                token = os.environ.get("NEXUS_MCP_ACCESS_TOKEN", "").strip()
                if not token:
                    print("http mode needs an access token: set NEXUS_MCP_ACCESS_TOKEN, or pass --sign-in")
                    return 1

    try:
        await drive(args.http, token, check)
    finally:
        if grant:  # also when setup or the checks failed: never leave the tokens live
            async with httpx2.AsyncClient(timeout=TIMEOUT) as http:
                revoked = await revoke(http, grant, args.http)
            print(
                "revoked the sign-in's tokens" if revoked else "REVOKE FAILED: run `server.py revoke-all` on the server"
            )
    print("cleaned up")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(anyio.run(main, sys.argv[1:]))
