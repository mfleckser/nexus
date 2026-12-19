"""Nexus MCP server: projects, features, tasks and calendar events for agents, over the Nexus API.

Every call goes through the Flask API with the bearer token, so writes get the API's
validation and cache invalidation and show up in the desktop app like any other client's.

Config: NEXUS_API_URL / NEXUS_API_TOKEN from the environment, else
MAIN_VITE_NEXUS_API_URL / MAIN_VITE_NEXUS_API_TOKEN from frontend/.env (the same
backend the desktop app uses), else the local default http://127.0.0.1:5001.

Transport (NEXUS_MCP_TRANSPORT):
- stdio (default): what Claude Code runs, registered in the repo's .mcp.json. No auth.
- http: stateless streamable HTTP at /mcp plus GET /healthz, bound to
  127.0.0.1:NEXUS_MCP_PORT (default 5002), for a custom connector in Claude reached
  through Tailscale Funnel on https://NEXUS_MCP_PUBLIC_HOST (port NEXUS_MCP_PUBLIC_PORT,
  default 443: Claude only connects to connectors on 443). Host/Origin headers must name
  that host or localhost (the SDK's DNS-rebinding check). /mcp needs an OAuth access token
  from the built-in single-owner authorization server (oauth.py): needs
  NEXUS_MCP_OWNER_PASSPHRASE_HASH, and NEXUS_MCP_PUBLIC_HOST (or NEXUS_MCP_LOCAL_AUTH=1 to
  test against http://localhost:<port> with MCP Inspector). NEXUS_MCP_DB is its SQLite file.

Commands: `python server.py` serves; `hash-passphrase`, `register-client` and `revoke-all`
manage the OAuth server (python server.py --help).
"""

import argparse
import json
import logging
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.context import CallNext, HandlerResult, ServerRequestContext
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse

if TYPE_CHECKING:  # imported where needed: stdio mode doesn't need oauth's dependencies (argon2)
    import oauth

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_URL = "http://127.0.0.1:5001"
TIMEOUT_SECONDS = 15

BIND_HOST = "127.0.0.1"  # http mode is only ever reached through a local proxy (Tailscale Funnel)
DEFAULT_MCP_PORT = 5002
DEFAULT_PUBLIC_PORT = 443  # the port Funnel serves NEXUS_MCP_PUBLIC_HOST on
LOCAL_HOSTS = ("127.0.0.1", "localhost", "[::1]")
TOOL_NAME = re.compile(r"[A-Za-z0-9_-]{1,64}")

log = logging.getLogger("nexus-mcp")

Status = Literal["todo", "active", "blocked", "complete", "cancelled"]
ClearableField = Literal["description", "due_at", "feature_id"]
Scope = Literal["this", "following", "all"]
ClearableEventField = Literal["description", "category"]
# Unmodified occurrences of a series come from list_events with id <master id>_<unix start>.
OCCURRENCE_ID = re.compile(r"_\d+$")

READ = ToolAnnotations(readOnlyHint=True, idempotentHint=True, openWorldHint=False)
WRITE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)

INSTRUCTIONS = """\
Nexus is Mark's personal planning app. Data model: projects contain features; tasks
belong to a project and optionally one of its features. Ids are UUID strings.

Task statuses: todo (not started), active (in progress), blocked (needs Mark's
attention before work can continue; say why in the feature notes), complete,
cancelled. There are no delete tools: cancel a task instead.

Feature notes are the shared log for a feature: design decisions, results, branch
names, open questions. Use append_feature_notes to add to them; it keeps what's there.
Use update_feature(notes=...) only to deliberately rewrite the whole text.

append_feature_notes and update_task return short acks only (ids and timestamps, plus
the task's status), not the notes or task body. Call get_feature / get_task when you
need the full text after a write.

Calendar events: list_events returns a window's events with recurring series expanded.
An event with recurring_event_id set is one occurrence of a series: to edit it, pass
update_event its recurring_event_id, original_start_at and a scope (this = only that
occurrence, following = it and later ones, all = the whole series). Events without
recurring_event_id are edited by event_id and take no scope. update_event returns only
{id, updated_at}; re-read with list_events. Events can't be deleted through these tools.
"""


class NexusError(ToolError):
    """An API failure, with a message safe to show the agent (never the token).
    A ToolError, so MCPServer passes its text on (other exceptions it hides)."""


def read_dotenv(path: Path) -> dict[str, str]:
    """KEY=VALUE lines of a .env file; comments and blank lines skipped."""
    values: dict[str, str] = {}
    try:
        lines = path.read_text().splitlines()
    except OSError:
        return values
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.removeprefix("export ").split("=", 1)
        value = value.strip()
        if value[:1] in ("'", '"') and value.count(value[0]) >= 2:
            value = value[1 : value.index(value[0], 1)]
        else:
            value = value.split(" #", 1)[0].strip()
        values[key.strip()] = value
    return values


def load_config(env=os.environ, dotenv_path: Path = REPO_ROOT / "frontend" / ".env") -> tuple[str, str]:
    """(base url without /api, token). The token may be empty; requests then fail with a clear message."""
    file = read_dotenv(dotenv_path)
    url = env.get("NEXUS_API_URL") or file.get("MAIN_VITE_NEXUS_API_URL") or DEFAULT_URL
    token = env.get("NEXUS_API_TOKEN") or file.get("MAIN_VITE_NEXUS_API_TOKEN") or ""
    return url.rstrip("/"), token


class NexusApi:
    """Minimal JSON client for the Nexus API."""

    def __init__(self, base_url: str, token: str, opener=urllib.request.urlopen):
        self.base_url = base_url.rstrip("/")
        self._token = token
        self._open = opener

    def __repr__(self) -> str:  # keep the token out of any debug output
        return f"NexusApi({self.base_url!r})"

    def request(self, method: str, path: str, body: dict | None = None, query: dict | None = None) -> Any:
        if not self._token:
            raise NexusError("No Nexus API token: set NEXUS_API_TOKEN, or MAIN_VITE_NEXUS_API_TOKEN in frontend/.env.")
        url = f"{self.base_url}/api/v1{path}"
        if query:
            url += "?" + urllib.parse.urlencode({k: v for k, v in query.items() if v is not None})
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Authorization", f"Bearer {self._token}")
        req.add_header("X-Nexus-Client", "agent")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with self._open(req, timeout=TIMEOUT_SECONDS) as res:
                return json.loads(res.read() or b"null")
        except ValueError:  # 2xx but not JSON (e.g. a proxy page): not the Nexus API
            raise NexusError(f"Nexus API at {self.base_url} returned a non-JSON response") from None
        except urllib.error.HTTPError as e:
            raise NexusError(f"Nexus API {e.code}: {_error_message(e)}") from None
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            reason = getattr(e, "reason", e)
            raise NexusError(f"Nexus API unreachable at {self.base_url}: {reason}") from None

    def get(self, path: str, **query) -> Any:
        return self.request("GET", path, query=query or None)

    def post(self, path: str, body: dict) -> Any:
        return self.request("POST", path, body)

    def put(self, path: str, body: dict) -> Any:
        return self.request("PUT", path, body)


def _error_message(e: urllib.error.HTTPError) -> str:
    try:
        payload = json.loads(e.read())
    except (ValueError, OSError):
        return e.reason or "request failed"
    if isinstance(payload, dict) and isinstance(payload.get("error"), str):
        return payload["error"]
    return e.reason or "request failed"


def _body(fields: dict[str, Any], clear: list[str] | None = None) -> dict[str, Any]:
    """A request body: the fields passed (not None), plus those in `clear` set to null."""
    body = {k: v for k, v in fields.items() if v is not None}
    for name in clear or []:
        if name in body:
            raise ToolError(f"{name} is both set and cleared")
        body[name] = None
    return body


def build_server(api: NexusApi, **server_options: Any) -> MCPServer:
    """The MCP server with every tool. server_options go to MCPServer (e.g. auth settings)."""
    server = MCPServer("nexus", instructions=INSTRUCTIONS, **server_options)

    def project_of_feature(feature_id: str) -> str:
        return api.get(f"/features/{feature_id}")["project_id"]

    @server.tool(annotations=READ)
    def list_projects() -> list[dict[str, Any]]:
        """List all projects (without notes): id, title, description, type, status."""
        return api.get("/projects")

    @server.tool(annotations=READ)
    def get_project(project_id: str) -> dict[str, Any]:
        """One project with its notes (the project-level notes text, may be null)."""
        return api.get(f"/projects/{project_id}")

    @server.tool(annotations=READ)
    def list_features(project_id: str) -> list[dict[str, Any]]:
        """A project's features (without notes): id, name, project_id, notes_updated_at, has_notes."""
        return api.get(f"/projects/{project_id}/features")

    @server.tool(annotations=READ)
    def get_feature(feature_id: str) -> dict[str, Any]:
        """One feature with its full notes text and `tasks`: every task in the feature, oldest first."""
        feature = api.get(f"/features/{feature_id}")
        return {**feature, "tasks": api.get("/tasks", feature_id=feature_id)}

    @server.tool(annotations=WRITE)
    def create_feature(project_id: str, name: str) -> dict[str, Any]:
        """Add a feature to a project. Returns the new feature."""
        return api.post(f"/projects/{project_id}/features", {"name": name})

    @server.tool(annotations=WRITE)
    def update_feature(feature_id: str, name: str | None = None, notes: str | None = None) -> dict[str, Any]:
        """Rename a feature and/or REPLACE its whole notes text. To add to the notes, use
        append_feature_notes instead. Returns the updated feature with notes."""
        body = _body({"name": name, "notes": notes})
        if not body:
            raise ToolError("pass name and/or notes")
        return api.put(f"/features/{feature_id}", body)

    @server.tool(annotations=WRITE)
    def append_feature_notes(feature_id: str, text: str) -> dict[str, Any]:
        """Append text (markdown) to a feature's notes, separated from what's there by a blank
        line. Existing notes are kept (it re-reads them first, so don't append to the same
        feature from two agents at once). Returns only {id, notes_updated_at}, not the
        notes; call get_feature for the full text."""
        if not text.strip():
            raise ToolError("text is empty")
        existing = api.get(f"/features/{feature_id}").get("notes") or ""
        notes = f"{existing.rstrip()}\n\n{text.strip()}" if existing.strip() else text.strip()
        feature = api.put(f"/features/{feature_id}", {"notes": notes})
        return {"id": feature["id"], "notes_updated_at": feature.get("notes_updated_at")}

    @server.tool(annotations=READ)
    def list_tasks(
        project_id: str | None = None, feature_id: str | None = None, status: list[Status] | None = None
    ) -> list[dict[str, Any]]:
        """Tasks, oldest first, filtered by any of project_id, feature_id and status (a task
        matches if its status is any of the listed ones). With no filters, returns every task."""
        statuses = ",".join(status) if status else None
        return api.get("/tasks", project_id=project_id, feature_id=feature_id, status=statuses)

    @server.tool(annotations=READ)
    def get_task(task_id: str) -> dict[str, Any]:
        """One task: title, description, status, due_at, completed_at, project_id, feature_id."""
        return api.get(f"/tasks/{task_id}")

    @server.tool(annotations=WRITE)
    def create_task(
        title: str,
        project_id: str | None = None,
        feature_id: str | None = None,
        description: str | None = None,
        due_at: str | None = None,
    ) -> dict[str, Any]:
        """Create a task (status todo). With feature_id, the task goes in that feature's
        project (project_id may be omitted). due_at is an ISO-8601 timestamp with offset.
        Returns the new task."""
        if feature_id:
            feature_project = project_of_feature(feature_id)
            if project_id and project_id != feature_project:
                raise ToolError(f"feature {feature_id} belongs to project {feature_project}, not {project_id}")
            project_id = feature_project
        body = _body({"title": title, "project_id": project_id, "feature_id": feature_id,
                      "description": description, "due_at": due_at})  # fmt: skip
        return api.post("/tasks", body)

    @server.tool(annotations=WRITE)
    def update_task(
        task_id: str,
        title: str | None = None,
        description: str | None = None,
        status: Status | None = None,
        feature_id: str | None = None,
        due_at: str | None = None,
        clear: list[ClearableField] | None = None,
    ) -> dict[str, Any]:
        """Change a task; only the fields you pass change. `clear` empties fields (e.g.
        ["due_at"]). Moving to a feature also moves the task to that feature's project.
        Returns only {id, status, updated_at}; call get_task for the full task."""
        body = _body({"title": title, "description": description, "status": status,
                      "feature_id": feature_id, "due_at": due_at}, clear)  # fmt: skip
        if feature_id:
            body["project_id"] = project_of_feature(feature_id)
        if not body:
            raise ToolError("nothing to change")
        task = api.put(f"/tasks/{task_id}", body)
        return {"id": task["id"], "status": task["status"], "updated_at": task.get("updated_at")}

    @server.tool(annotations=READ)
    def list_events(start: str, end: str) -> list[dict[str, Any]]:
        """Calendar events overlapping [start, end), sorted by start. start and end are
        ISO-8601 timestamps with offset, start before end. Keep windows small (days to a
        few weeks): recurring series are expanded into one entry per occurrence. An entry
        with recurring_event_id set is an occurrence of a series (it also carries
        original_start_at and the series' rrule); edit it with update_event and a scope.
        All-day events (all_day true) span local midnights of their timezone, end exclusive."""
        return api.get("/events", start=start, end=end)

    @server.tool(annotations=WRITE)
    def create_event(
        title: str,
        start_at: str,
        end_at: str,
        all_day: bool | None = None,
        description: str | None = None,
        category: str | None = None,
        timezone: str | None = None,
        rrule: str | None = None,
    ) -> dict[str, Any]:
        """Create a calendar event. start_at / end_at are ISO-8601 timestamps with offset
        (end after start). timezone is an IANA zone (default UTC); use Mark's zone. An
        all-day event must start at midnight of its first day and end at midnight after
        its last, in its timezone. rrule makes it repeat: an RFC 5545 RRULE body without
        the "RRULE:" prefix, e.g. "FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10". Returns the new event."""
        body = _body({"title": title, "start_at": start_at, "end_at": end_at, "all_day": all_day,
                      "description": description, "category": category, "timezone": timezone,
                      "rrule": rrule})  # fmt: skip
        return api.post("/events", body)

    @server.tool(annotations=WRITE)
    def update_event(
        event_id: str | None = None,
        recurring_event_id: str | None = None,
        original_start_at: str | None = None,
        scope: Scope | None = None,
        title: str | None = None,
        description: str | None = None,
        category: str | None = None,
        start_at: str | None = None,
        end_at: str | None = None,
        all_day: bool | None = None,
        timezone: str | None = None,
        rrule: str | None = None,
        clear: list[ClearableEventField] | None = None,
    ) -> dict[str, Any]:
        """Change a calendar event; only the fields you pass change. `clear` empties fields
        (e.g. ["category"]). Timestamps are ISO-8601 with offset.

        A plain event (no recurring_event_id in list_events): pass event_id, no scope. Its
        rrule may be set to make it a series.

        An occurrence of a series (recurring_event_id set in list_events, edited or not):
        pass its recurring_event_id and original_start_at, unchanged from list_events, and
        scope: "this" (only that occurrence), "following" (it and later ones) or "all" (the
        whole series). There is no default scope. rrule can't be changed here.

        Returns only {id, updated_at}; re-read with list_events."""
        body = _body({"title": title, "description": description, "category": category, "start_at": start_at,
                      "end_at": end_at, "all_day": all_day, "timezone": timezone, "rrule": rrule}, clear)  # fmt: skip

        if recurring_event_id or original_start_at:
            if not (recurring_event_id and original_start_at):
                raise ToolError("a recurring occurrence needs both recurring_event_id and original_start_at")
            if not scope:
                raise ToolError("editing a recurring occurrence needs scope: this, following or all")
            if rrule is not None:
                raise ToolError("rrule can only be changed on a plain event")
            path = f"/events/{recurring_event_id}/occurrences/{urllib.parse.quote(original_start_at, safe='')}"
        else:
            if not event_id:
                raise ToolError("pass event_id, or recurring_event_id + original_start_at + scope")
            if scope:
                raise ToolError("scope is only for recurring occurrences (recurring_event_id + original_start_at)")
            if OCCURRENCE_ID.search(event_id):
                raise ToolError(
                    f"{event_id} is an occurrence of a series: pass its recurring_event_id, original_start_at and scope"
                )
            path = f"/events/{event_id}"
        if not body:
            raise ToolError("nothing to change")
        event = api.put(path, {**body, "scope": scope} if scope else body)
        return {"id": event["id"], "updated_at": event.get("updated_at")}

    return server


def load_transport(env=os.environ) -> Literal["stdio", "http"]:
    transport = (env.get("NEXUS_MCP_TRANSPORT") or "stdio").strip().lower()
    if transport not in ("stdio", "http"):
        raise SystemExit(f"NEXUS_MCP_TRANSPORT must be stdio or http, not {transport!r}")
    return transport


@dataclass(frozen=True)
class HttpSettings:
    """http mode's settings, from the environment (see from_env)."""

    port: int = DEFAULT_MCP_PORT
    public_host: str | None = None  # the Funnel name, e.g. pi.tailnet.ts.net
    public_port: int = DEFAULT_PUBLIC_PORT  # the port Funnel serves it on
    allow_unauthenticated: bool = False
    local_auth: bool = False  # OAuth for http://localhost:<port> only (Inspector), no public host

    @property
    def public_base_url(self) -> str | None:
        """https://<public_host>, with :<public_port> unless it's 443; None without a public host."""
        if not self.public_host:
            return None
        port = "" if self.public_port == 443 else f":{self.public_port}"
        return f"https://{self.public_host}{port}"

    @classmethod
    def from_env(cls, env=os.environ) -> "HttpSettings":
        port = _port_from_env(env, "NEXUS_MCP_PORT", DEFAULT_MCP_PORT)
        public_port = _port_from_env(env, "NEXUS_MCP_PUBLIC_PORT", DEFAULT_PUBLIC_PORT)
        public_host = (env.get("NEXUS_MCP_PUBLIC_HOST") or "").strip().lower() or None
        if public_host and not re.fullmatch(r"[a-z0-9-]+(\.[a-z0-9-]+)*", public_host):
            raise SystemExit(
                "NEXUS_MCP_PUBLIC_HOST must be a bare host name like pi.tailnet.ts.net (no scheme, port or path)"
            )
        # Dev-only escape hatch: serve /mcp without OAuth. main() refuses it together with
        # the public host, so only localhost Host headers get through. Never set it on a host
        # with Funnel on (./serve always clears it).
        allow_unauthenticated = env.get("NEXUS_MCP_ALLOW_UNAUTHENTICATED") == "1"
        local_auth = env.get("NEXUS_MCP_LOCAL_AUTH") == "1"
        return cls(
            port=port,
            public_host=public_host,
            public_port=public_port,
            allow_unauthenticated=allow_unauthenticated,
            local_auth=local_auth,
        )


def _port_from_env(env, name: str, default: int) -> int:
    raw = (env.get(name) or str(default)).strip()
    port = int(raw) if raw.isascii() and raw.isdigit() else 0
    if not 0 < port < 65536:
        raise SystemExit(f"{name} must be a port number (1-65535), not {raw!r}")
    return port


def load_auth_config(env, settings: HttpSettings) -> "oauth.AuthConfig":
    """The OAuth server's settings. The issuer (and so the token audience, issuer + /mcp) is the
    public Funnel URL (settings.public_base_url), or http://localhost:<port> when testing
    locally with NEXUS_MCP_LOCAL_AUTH=1."""
    import oauth

    passphrase_hash = oauth.load_passphrase_hash(env)
    if settings.public_host and settings.local_auth:
        raise SystemExit("NEXUS_MCP_LOCAL_AUTH=1 is for testing without a public host: unset NEXUS_MCP_PUBLIC_HOST")
    if settings.public_base_url:
        issuer = settings.public_base_url
    elif settings.local_auth:
        issuer = f"http://localhost:{settings.port}"
    else:
        raise SystemExit(
            "http mode needs NEXUS_MCP_PUBLIC_HOST, the Funnel name Claude reaches it at (e.g. pi.tailnet.ts.net). "
            "To test OAuth locally (MCP Inspector at http://localhost:<port>/mcp), set NEXUS_MCP_LOCAL_AUTH=1 instead."
        )
    return oauth.AuthConfig(issuer=issuer, passphrase_hash=passphrase_hash, db_path=oauth.load_db_path(env))


def transport_security(settings: HttpSettings) -> TransportSecuritySettings:
    """DNS-rebinding protection for /mcp: Host and Origin must be localhost or the public host
    (bare, or with its public port, e.g. :443). Origin may be absent (server-to-server clients send none)."""
    hosts = [*LOCAL_HOSTS, *(f"{h}:*" for h in LOCAL_HOSTS)]
    origins = [*(f"http://{h}" for h in LOCAL_HOSTS), *(f"http://{h}:*" for h in LOCAL_HOSTS)]
    if settings.public_host:
        public = [settings.public_host, f"{settings.public_host}:{settings.public_port}"]
        hosts += public
        origins += [f"https://{h}" for h in public]
    return TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=hosts, allowed_origins=origins)


async def log_tool_calls(ctx: ServerRequestContext[Any, Any], call_next: CallNext) -> HandlerResult:
    """MCP middleware: one log line per tool call with only its name, the OAuth client id
    (when auth is on) and ok/error. Never arguments, results or tokens."""
    if ctx.method != "tools/call":
        return await call_next(ctx)
    name = ctx.params.get("name") if ctx.params else None
    name = name if isinstance(name, str) and TOOL_NAME.fullmatch(name) else "?"  # client-supplied text
    access = get_access_token()
    status = "error"
    try:
        result = await call_next(ctx)
        failed = getattr(result, "is_error", None) or (isinstance(result, dict) and result.get("isError"))
        status = "error" if failed else "ok"
        return result
    finally:
        log.info("tool=%s client=%s status=%s", name, access.client_id if access else "-", status)


async def healthz(request: Request) -> JSONResponse:
    return JSONResponse({"ok": True})


def build_http_app(
    api: NexusApi, settings: HttpSettings, provider: "oauth.OAuthProvider | None" = None, **server_options: Any
) -> Starlette:
    """The ASGI app for http mode: stateless streamable HTTP at /mcp (JSON responses, no
    sessions) and an unauthenticated GET /healthz. With an OAuth provider, the SDK serves the
    OAuth routes (metadata, /authorize, /token, /register, /revoke) and requires a valid access
    token on /mcp; the provider's consent page is /consent. Without one, /mcp is open (dev
    only, see main). server_options go to MCPServer."""
    if provider:
        server_options = {**provider.server_options(), **server_options}
    server = build_server(api, **server_options)
    server.middleware.append(log_tool_calls)
    server.custom_route("/healthz", methods=["GET"], include_in_schema=False)(healthz)
    app = server.streamable_http_app(
        streamable_http_path="/mcp",
        stateless_http=True,
        json_response=True,
        transport_security=transport_security(settings),
        host=BIND_HOST,
    )
    if provider:
        provider.install(app)
    return app


def command_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="server.py",
        description="Nexus MCP server. With no command, serves over NEXUS_MCP_TRANSPORT (stdio or http).",
    )
    commands = parser.add_subparsers(dest="command", metavar="command")
    commands.add_parser("hash-passphrase", help="prompt for a new owner passphrase and print its hash")
    register = commands.add_parser(
        "register-client", help="register an OAuth client by hand and print its id and secret"
    )
    register.add_argument("--name", default="Claude", help="shown on the consent page (default: Claude)")
    register.add_argument(
        "--redirect-uri",
        action="append",
        dest="redirect_uris",
        metavar="URI",
        help="repeatable; default: Claude's OAuth callback URLs",
    )
    register.add_argument(
        "--auth-method",
        choices=["client_secret_post", "client_secret_basic", "none"],
        default="client_secret_post",
        help="how it authenticates at /token; none = a public client (PKCE only, no secret)",
    )
    commands.add_parser("revoke-all", help="revoke every access and refresh token")
    return parser


def run_command(args: argparse.Namespace, env) -> None:
    import oauth

    if args.command == "hash-passphrase":
        oauth.hash_passphrase_command()
        return
    # Run by hand on the Pi, so NEXUS_MCP_DB may only be in tools/nexus-mcp/.env (what ./serve reads).
    db_env = {**read_dotenv(Path(__file__).resolve().parent / ".env"), **env}
    path = oauth.load_db_path(db_env)
    if args.command == "revoke-all" and not path.exists():
        raise SystemExit(f"No auth database at {path}: run this as the server's user, with its NEXUS_MCP_DB.")
    store = oauth.Store(path)
    try:
        if args.command == "register-client":
            oauth.register_client_command(store, args.name, args.redirect_uris, args.auth_method)
        else:
            oauth.revoke_all_command(store)
    finally:
        store.close()


def main(env=os.environ, argv: list[str] | None = None):
    args = command_parser().parse_args(argv or [])
    if args.command:
        run_command(args, env)
        return
    transport = load_transport(env)
    api = NexusApi(*load_config(env))
    if transport == "stdio":
        build_server(api).run()
        return
    settings = HttpSettings.from_env(env)
    if settings.allow_unauthenticated:
        if settings.public_host:
            raise SystemExit(
                "NEXUS_MCP_ALLOW_UNAUTHENTICATED=1 is for local testing only: unset NEXUS_MCP_PUBLIC_HOST, "
                "so the public Funnel name can't reach the unauthenticated tools."
            )
        provider = None
    else:
        import oauth

        config = load_auth_config(env, settings)
        provider = oauth.OAuthProvider(config, oauth.Store(config.db_path))
    import uvicorn

    app = build_http_app(api, settings, provider)
    # Per-call logging is log_tool_calls' line. The SDK's INFO lines would add tool error
    # text and per-request session noise; its warnings (rejected Host/Origin) still show.
    logging.getLogger("mcp").setLevel(logging.WARNING)
    if provider:
        log.info("OAuth on: issuer %s, tokens for %s", provider.config.issuer, provider.config.resource)
    else:
        log.warning("NEXUS_MCP_ALLOW_UNAUTHENTICATED=1: /mcp is open to anything that can reach localhost")
    # No access log: it would add client addresses and paths to the tool/client/status line.
    # No proxy headers: the consent page's lockout reads X-Forwarded-For itself (oauth.client_ip).
    uvicorn.run(app, host=BIND_HOST, port=settings.port, access_log=False, log_level="info", proxy_headers=False)


if __name__ == "__main__":
    main(argv=sys.argv[1:])
