"""Single-owner OAuth 2.1 authorization server for nexus-mcp's http mode (the Claude connector).

The SDK serves the protocol: authorization-server and protected-resource metadata,
/authorize (request checks), /token (PKCE S256, redirect_uri match, code expiry), /register
(dynamic client registration), /revoke, and the bearer check on /mcp (401 with
WWW-Authenticate, token audience). This module is the provider behind those routes plus what
the SDK leaves to it:

- a consent page (/consent) where the owner types a passphrase, checked against an argon2id
  hash (NEXUS_MCP_OWNER_PASSPHRASE_HASH); 5 wrong tries lock it for 15 minutes, per client IP
  and globally;
- a redirect-URI allow-list for registration: Claude's callback, and loopback for MCP Inspector;
- storage in SQLite at NEXUS_MCP_DB (outside the repo): clients, 60-second single-use codes,
  and opaque tokens kept only as SHA-256 hashes. Access tokens last an hour, refresh tokens 30
  days and rotate on use. Tokens from one sign-in share a family: replaying a used code or
  a rotated refresh token, or revoking any token, revokes the family.

Never logged or returned: the passphrase, its hash, raw tokens or codes.
"""

import getpass
import hashlib
import hmac
import html
import json
import logging
import os
import secrets
import sqlite3
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import anyio.to_thread
from argon2 import PasswordHasher, Type, extract_parameters
from argon2.exceptions import InvalidHashError, VerificationError
from mcp.server.auth.middleware.client_auth import AuthenticationError, ClientAuthenticator
from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    AuthorizationParams,
    AuthorizeError,
    RefreshToken,
    RegistrationError,
    TokenError,
    construct_redirect_uri,
)
from mcp.server.auth.routes import REVOCATION_PATH
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.transport_security import RequestBodyLimitMiddleware
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from mcp.shared.inbound import MCP_PROTOCOL_VERSION_HEADER
from pydantic import AnyHttpUrl, AnyUrl, ValidationError
from starlette.applications import Starlette
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.routing import Route, request_response

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DB = "~/.local/share/nexus-mcp/auth.db"

SCOPE = "nexus"  # the one scope: every tool
# Claude's OAuth callback (claude.ai, per Anthropic's connector docs; claude.com for the same app on
# its newer domain). Loopback redirect URIs (MCP Inspector) are allowed on top of these.
CLAUDE_CALLBACKS = ("https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback")
LOOPBACK_HOSTS = ("localhost", "127.0.0.1", "[::1]")

ACCESS_TTL = 60 * 60
REFRESH_TTL = 30 * 24 * 60 * 60
CODE_TTL = 60
PENDING_TTL = 10 * 60  # how long a consent page stays usable
MAX_PENDING_PER_CLIENT = 10  # beyond this a client's oldest pending request goes (others' are untouched)
MAX_PENDING = 2000  # beyond this the oldest pending request goes
REFRESH_GRACE = 60  # a used refresh token may be presented once more this soon (a lost or concurrent reply)
FORM_LIMIT = 16 * 1024  # request body limit for /consent and /revoke
MAX_PASSPHRASE = 1024
NO_STORE = {"Cache-Control": "no-store", "Pragma": "no-cache"}
LOCK_TRIES = 5
LOCK_SECONDS = 15 * 60
MIN_PASSPHRASE = 12
STALE_CLIENT_SECONDS = 24 * 60 * 60  # registered clients that never got a token are pruned after this
MAX_UNUSED_CLIENTS = 100  # beyond this the oldest never-used registration is dropped

log = logging.getLogger("nexus-mcp")
_hasher = PasswordHasher()  # argon2id, the library's (RFC 9106) defaults


def _digest(secret: str) -> str:
    """How codes and tokens are stored: they're 256-bit random, so a plain hash suffices."""
    return hashlib.sha256(secret.encode()).hexdigest()


def same_url(a: str, b: str) -> bool:
    """URL equality as the SDK's bearer check does it (case, default port, trailing slash aside)."""
    try:
        return str(AnyHttpUrl(a)).removesuffix("/") == str(AnyHttpUrl(b)).removesuffix("/")
    except ValidationError:
        return False


# --- configuration -------------------------------------------------------------------------


def check_passphrase_hash(value: str) -> str:
    """The hash, if it's an argon2id hash; else exits with a message (never echoing the value)."""
    try:
        params = extract_parameters(value)
    except (InvalidHashError, ValueError):
        params = None
    if params is None or params.type is not Type.ID:
        raise SystemExit(
            "NEXUS_MCP_OWNER_PASSPHRASE_HASH is not an argon2id hash: make one with "
            "`venv/bin/python server.py hash-passphrase` and paste its output as-is."
        )
    return value


def load_passphrase_hash(env) -> str:
    value = (env.get("NEXUS_MCP_OWNER_PASSPHRASE_HASH") or "").strip()
    if not value:
        raise SystemExit(
            "http mode needs NEXUS_MCP_OWNER_PASSPHRASE_HASH (the consent-page passphrase): make one with "
            "`venv/bin/python server.py hash-passphrase`."
        )
    return check_passphrase_hash(value)


def load_db_path(env) -> Path:
    raw = (env.get("NEXUS_MCP_DB") or "").strip() or DEFAULT_DB
    path = Path(raw).expanduser().resolve()
    if path.is_relative_to(REPO_ROOT):
        raise SystemExit(f"NEXUS_MCP_DB must be outside the repo (it holds client secrets), not {path}")
    return path


@dataclass(frozen=True)
class AuthConfig:
    issuer: str  # HttpSettings.public_base_url (https://<public host>), or http://localhost:<port> locally
    passphrase_hash: str
    db_path: Path

    @property
    def resource(self) -> str:
        """The MCP endpoint, which tokens are bound to (their audience)."""
        return f"{self.issuer}/mcp"

    def __repr__(self) -> str:  # keep the hash out of any debug output
        return f"AuthConfig(issuer={self.issuer!r}, db_path={str(self.db_path)!r})"


# --- storage -------------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS clients (
    client_id TEXT PRIMARY KEY,
    info TEXT NOT NULL,             -- OAuthClientInformationFull as JSON
    manual INTEGER NOT NULL,        -- from register-client: never pruned
    created_at REAL NOT NULL,
    signed_in INTEGER NOT NULL DEFAULT 0  -- has had tokens: never pruned
);
CREATE TABLE IF NOT EXISTS codes (
    code_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    grant_info TEXT NOT NULL,       -- scopes, PKCE challenge and redirect URI as JSON
    expires_at REAL NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    family TEXT                     -- the token family it was exchanged for
);
CREATE TABLE IF NOT EXISTS tokens (
    token_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
    client_id TEXT NOT NULL,
    family TEXT NOT NULL,
    scopes TEXT NOT NULL,
    resource TEXT NOT NULL,
    expires_at REAL NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,  -- rotated or revoked; kept until expiry to spot reuse
    rotated_at REAL,                -- when a refresh token was used up by a refresh
    retried INTEGER NOT NULL DEFAULT 0  -- it has had its one retry (REFRESH_GRACE)
);
CREATE INDEX IF NOT EXISTS tokens_family ON tokens (family);
CREATE INDEX IF NOT EXISTS tokens_client ON tokens (client_id);
"""


@dataclass(frozen=True)
class TokenRow:
    kind: str
    client_id: str
    family: str
    scopes: list[str]
    resource: str
    expires_at: float
    revoked: bool
    rotated_at: float | None
    retried: bool


class Store:
    """Clients, codes and token hashes in one SQLite file (created 0600 in a 0700 directory).
    One connection behind a lock: the server is one process, and the CLI commands open their own."""

    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600, exist_ok=True)
        os.chmod(path, 0o600)
        self._db = sqlite3.connect(path, check_same_thread=False, timeout=5)
        self._lock = threading.Lock()
        with self._lock, self._db:
            self._db.executescript(SCHEMA)

    def close(self) -> None:
        self._db.close()

    def _run(self, sql: str, args: tuple = ()) -> sqlite3.Cursor:
        with self._lock, self._db:
            return self._db.execute(sql, args)

    # clients

    def add_client(self, info: OAuthClientInformationFull, manual: bool = False) -> None:
        self._run(
            "INSERT INTO clients (client_id, info, manual, created_at) VALUES (?, ?, ?, ?)",
            (info.client_id, info.model_dump_json(exclude_none=True), int(manual), time.time()),
        )

    def client(self, client_id: str) -> OAuthClientInformationFull | None:
        row = self._run("SELECT info FROM clients WHERE client_id = ?", (client_id,)).fetchone()
        return OAuthClientInformationFull.model_validate_json(row[0]) if row else None

    def prune_unused_clients(self, keep: int, busy: set[str]) -> None:
        """Drops self-registered clients that never got a token once they're a day old, and the
        oldest of them beyond `keep` (so a registration flood can't fill the DB), sparing clients
        mid sign-in: `busy` (a consent page open) or holding an unexchanged code."""
        now = time.time()
        with self._lock, self._db:
            rows = self._db.execute(
                "SELECT client_id, created_at FROM clients WHERE manual = 0 AND signed_in = 0"
                " AND client_id NOT IN (SELECT client_id FROM codes WHERE used = 0 AND expires_at >= ?)"
                " ORDER BY created_at DESC, rowid DESC",
                (now,),
            ).fetchall()
            idle = [(cid, created) for cid, created in rows if cid not in busy]
            doomed = [cid for n, (cid, created) in enumerate(idle) if n >= keep or created < now - STALE_CLIENT_SECONDS]
            self._db.executemany("DELETE FROM clients WHERE client_id = ?", [(cid,) for cid in doomed])

    # authorization codes

    def add_code(self, code: str, client_id: str, grant_info: dict[str, Any], expires_at: float) -> None:
        self._run(
            "INSERT INTO codes (code_hash, client_id, grant_info, expires_at) VALUES (?, ?, ?, ?)",
            (_digest(code), client_id, json.dumps(grant_info), expires_at),
        )

    def code(self, code: str) -> tuple[str, dict[str, Any], float, bool, str | None] | None:
        """(client_id, grant_info, expires_at, used, family)."""
        row = self._run(
            "SELECT client_id, grant_info, expires_at, used, family FROM codes WHERE code_hash = ?", (_digest(code),)
        ).fetchone()
        return (row[0], json.loads(row[1]), row[2], bool(row[3]), row[4]) if row else None

    def use_code(self, code: str, family: str) -> bool:
        """Marks the code used, recording the family it buys; False if it already was."""
        cur = self._run(
            "UPDATE codes SET used = 1, family = ? WHERE code_hash = ? AND used = 0", (family, _digest(code))
        )
        return cur.rowcount == 1

    # tokens

    def add_tokens(self, rows: list[tuple[str, str, str, str, list[str], str, float]]) -> None:
        """rows: (raw token, kind, client_id, family, scopes, resource, expires_at)."""
        now = time.time()
        with self._lock, self._db:
            self._db.executemany("UPDATE clients SET signed_in = 1 WHERE client_id = ?", {(r[2],) for r in rows})
            # Expired rows can't be used or reused any more; codes are kept a little past expiry
            # so a late replay still revokes what the code bought.
            self._db.execute("DELETE FROM tokens WHERE expires_at < ?", (now,))
            self._db.execute("DELETE FROM codes WHERE expires_at < ?", (now - 10 * 60,))
            self._db.executemany(
                "INSERT INTO tokens (token_hash, kind, client_id, family, scopes, resource, expires_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                [(_digest(t), kind, cid, fam, " ".join(sc), res, exp) for t, kind, cid, fam, sc, res, exp in rows],
            )

    def token(self, token: str, kind: str | None = None) -> TokenRow | None:
        row = self._run(
            "SELECT kind, client_id, family, scopes, resource, expires_at, revoked, rotated_at, retried FROM tokens"
            " WHERE token_hash = ?",
            (_digest(token),),
        ).fetchone()
        if not row or (kind and row[0] != kind):
            return None
        return TokenRow(row[0], row[1], row[2], row[3].split(), row[4], row[5], bool(row[6]), row[7], bool(row[8]))

    def claim_retry(self, token: str) -> bool:
        """Uses up a rotated refresh token's one retry; False if it already had it."""
        cur = self._run(
            "UPDATE tokens SET retried = 1 WHERE token_hash = ? AND kind = 'refresh' AND rotated_at IS NOT NULL"
            " AND retried = 0",
            (_digest(token),),
        )
        return cur.rowcount == 1

    def family_live(self, family: str) -> bool:
        """Whether the family still has a usable refresh token (it wasn't revoked)."""
        row = self._run(
            "SELECT 1 FROM tokens WHERE family = ? AND kind = 'refresh' AND revoked = 0 AND expires_at >= ?",
            (family, time.time()),
        ).fetchone()
        return row is not None

    def rotate_refresh(self, token: str) -> bool:
        """Retires a refresh token and its family's access tokens; False if it was already retired."""
        with self._lock, self._db:
            cur = self._db.execute(
                "UPDATE tokens SET revoked = 1, rotated_at = ? WHERE token_hash = ? AND kind = 'refresh'"
                " AND revoked = 0",
                (time.time(), _digest(token)),
            )
            if cur.rowcount != 1:
                return False
            self._db.execute(
                "UPDATE tokens SET revoked = 1 WHERE kind = 'access'"
                " AND family = (SELECT family FROM tokens WHERE token_hash = ?)",
                (_digest(token),),
            )
            return True

    def revoke_family(self, family: str) -> int:
        return self._run("UPDATE tokens SET revoked = 1 WHERE family = ? AND revoked = 0", (family,)).rowcount

    def revoke_all(self) -> int:
        """Deletes every token and code; returns how many tokens were still live."""
        with self._lock, self._db:
            live = self._db.execute(
                "SELECT COUNT(*) FROM tokens WHERE revoked = 0 AND expires_at >= ?", (time.time(),)
            ).fetchone()[0]
            self._db.execute("DELETE FROM tokens")
            self._db.execute("DELETE FROM codes")
            return live


# --- passphrase and lockout ----------------------------------------------------------------


def verify_passphrase(passphrase_hash: str, passphrase: str) -> bool:
    try:
        return _hasher.verify(passphrase_hash, passphrase)  # constant-time compare inside
    except (VerificationError, InvalidHashError):
        return False


GLOBAL = "global"


class Lockout:
    """5 wrong passphrases within 15 minutes lock the consent page for 15 minutes, for that
    client IP and, counting every IP, for everyone. In memory: the server is one process."""

    def __init__(self, tries: int = LOCK_TRIES, seconds: int = LOCK_SECONDS):
        self.tries, self.seconds = tries, seconds
        self._failures: dict[str, list[float]] = {}
        self._until: dict[str, float] = {}

    def remaining(self, ip: str) -> int:
        """Seconds until a lock on this IP or the global one lifts; 0 if neither is locked."""
        now = time.time()
        return max(0, *(int(self._until.get(key, 0) - now + 0.999) for key in (GLOBAL, f"ip:{ip}")))

    def fail(self, ip: str) -> bool:
        """Counts a wrong passphrase; True if that locked the IP or everyone."""
        now = time.time()
        if len(self._failures) > 1000:  # forget IPs with no recent failures
            self._failures = {k: v for k, v in self._failures.items() if v and v[-1] > now - self.seconds}
            self._until = {k: v for k, v in self._until.items() if v > now}
        locked = False
        for key in (GLOBAL, f"ip:{ip}"):
            recent = [t for t in self._failures.get(key, []) if t > now - self.seconds] + [now]
            if len(recent) >= self.tries:
                self._until[key] = now + self.seconds
                recent, locked = [], True
            self._failures[key] = recent
        return locked

    def succeed(self, ip: str) -> None:
        self._failures.pop(f"ip:{ip}", None)
        self._failures.pop(GLOBAL, None)


def client_ip(request: Request) -> str:
    """The caller's IP. Funnel connects from 127.0.0.1 and appends the real client to
    X-Forwarded-For, so from loopback the last entry is used (earlier ones are the client's own
    claims). From anywhere else the header is ignored."""
    peer = request.client.host if request.client else ""
    if peer in ("127.0.0.1", "::1", "localhost"):
        forwarded = ",".join(request.headers.getlist("x-forwarded-for")).split(",")[-1].strip()
        if forwarded:
            return forwarded[:64]
    return peer or "unknown"


# --- the provider --------------------------------------------------------------------------


@dataclass
class Pending:
    client_id: str
    params: AuthorizationParams
    expires_at: float


def allowed_redirect_uri(uri: AnyUrl | str) -> bool:
    """Claude's callback exactly, or a plain http loopback URL (any port and path) for Inspector."""
    uri = uri if isinstance(uri, AnyUrl) else AnyUrl(uri)
    if str(uri) in CLAUDE_CALLBACKS:
        return True
    return (
        uri.scheme == "http"
        and uri.host in LOOPBACK_HOSTS
        and not uri.username
        and not uri.password
        and not uri.fragment
    )


class OAuthProvider:
    """The SDK's OAuthAuthorizationServerProvider for one owner, plus the consent page."""

    def __init__(self, config: AuthConfig, store: Store):
        self.config = config
        self.store = store
        self.lockout = Lockout()
        self._pending: dict[str, Pending] = {}
        self._verifying = False  # one passphrase check at a time (argon2 takes 64 MiB and real time)
        self.settings = AuthSettings(
            issuer_url=config.issuer,
            resource_server_url=config.resource,
            validate_token_resource=True,  # the bearer check refuses tokens bound to another resource
            required_scopes=[SCOPE],
            client_registration_options=ClientRegistrationOptions(
                enabled=True, valid_scopes=[SCOPE], default_scopes=[SCOPE]
            ),
            revocation_options=RevocationOptions(enabled=True),
        )

    def server_options(self) -> dict[str, Any]:
        """MCPServer options that turn auth on (see server.build_http_app)."""
        return {"auth": self.settings, "auth_server_provider": self}

    # clients

    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        return self.store.client(client_id)

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        for uri in client_info.redirect_uris or []:
            if not allowed_redirect_uri(uri):
                log.warning("auth: registration refused: redirect URI not allowed")
                raise RegistrationError(
                    "invalid_redirect_uri",
                    "redirect URIs must be Claude's OAuth callback or http://localhost (MCP Inspector)",
                )
        self.store.add_client(client_info)
        self.store.prune_unused_clients(MAX_UNUSED_CLIENTS, busy={p.client_id for p in self._pending.values()})
        log.info("auth: registered client=%s", client_info.client_id)

    # authorization: /authorize (checked by the SDK) hands over here, and the owner approves on /consent

    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        if params.resource is not None and not same_url(params.resource, self.config.resource):
            raise AuthorizeError("invalid_target", f"this server only issues tokens for {self.config.resource}")
        now = time.time()
        self._pending = {k: p for k, p in self._pending.items() if p.expires_at > now}
        mine = [k for k, p in self._pending.items() if p.client_id == client.client_id]
        for key in mine[: max(0, len(mine) - MAX_PENDING_PER_CLIENT + 1)]:  # oldest first
            del self._pending[key]
        while len(self._pending) >= MAX_PENDING:
            del self._pending[next(iter(self._pending))]
        nonce = secrets.token_urlsafe(32)
        self._pending[nonce] = Pending(client.client_id, params, now + PENDING_TTL)
        return f"/consent?request={nonce}"

    def _pending_request(self, nonce: object) -> Pending | None:
        pending = self._pending.get(nonce) if isinstance(nonce, str) else None
        return pending if pending and pending.expires_at > time.time() else None

    async def consent(self, request: Request) -> Response:
        """GET: the consent form. POST: approve (with the passphrase) or deny. The form names a
        pending request by a random single-use nonce held server-side, so nothing in it can be
        forged into an approval without the passphrase."""
        if request.method == "GET":
            nonce = request.query_params.get("request")
            pending = self._pending_request(nonce)
            if not pending:
                return _page(EXPIRED, 400)
            return await self._form(nonce, pending)

        form = await request.form()
        nonce = form.get("request")
        pending = self._pending_request(nonce)
        if not pending:
            return _page(EXPIRED, 400)
        client_id = pending.client_id
        params = pending.params

        if form.get("action") == "deny":
            self._pending.pop(nonce, None)
            log.info("auth: consent denied client=%s", client_id)
            return self._redirect(params, error="access_denied")

        ip = client_ip(request)
        if wait := self.lockout.remaining(ip):
            log.warning("auth: consent attempt while locked client=%s", client_id)
            return await self._form(nonce, pending, f"Too many wrong tries. Try again in {-(-wait // 60)} min.", 429)
        # One check at a time, so the lockout counts every guess before the next one runs (and
        # parallel guesses can't pile up argon2's memory). Checked and set with no await between.
        if self._verifying:
            return await self._form(nonce, pending, "Another sign-in is being checked. Try again.", 429)
        passphrase = form.get("passphrase")
        passphrase = passphrase if isinstance(passphrase, str) else ""
        self._verifying = True
        try:
            ok = len(passphrase) <= MAX_PASSPHRASE and await anyio.to_thread.run_sync(
                verify_passphrase, self.config.passphrase_hash, passphrase
            )
        finally:
            self._verifying = False
        if not ok:
            locked = self.lockout.fail(ip)
            log.warning("auth: wrong passphrase client=%s", client_id)
            if locked:
                log.warning("auth: consent locked for %d minutes after repeated wrong passphrases", LOCK_SECONDS // 60)
            return await self._form(nonce, pending, "Wrong passphrase.", 401)
        self.lockout.succeed(ip)
        if self._pending.pop(nonce, None) is None:  # approved twice at once
            return _page(EXPIRED, 400)

        code = secrets.token_urlsafe(32)
        grant_info = {
            "scopes": params.scopes or [SCOPE],
            "code_challenge": params.code_challenge,
            "redirect_uri": str(params.redirect_uri),
            "redirect_uri_provided_explicitly": params.redirect_uri_provided_explicitly,
        }
        self.store.add_code(code, client_id, grant_info, time.time() + CODE_TTL)
        log.info("auth: consent granted client=%s", client_id)
        return self._redirect(params, code=code)

    async def _form(self, nonce: str, pending: Pending, error: str = "", status: int = 200) -> Response:
        client = await self.get_client(pending.client_id)
        name = (client.client_name if client and client.client_name else "An app")[:80]
        host = urlsplit(str(pending.params.redirect_uri)).netloc
        body = FORM.format(
            name=html.escape(name),
            host=html.escape(host),
            nonce=html.escape(nonce),
            error=f'<p class="error" role="alert">{html.escape(error)}</p>' if error else "",
        )
        return _page(body, status)

    def _redirect(self, params: AuthorizationParams, **result: str) -> Response:
        # RFC 9207 iss: the metadata's issuer string exactly, so the client can tell which server answered.
        url = construct_redirect_uri(
            str(params.redirect_uri), **result, state=params.state, iss=str(self.settings.issuer_url)
        )
        return RedirectResponse(url, status_code=303, headers={"Cache-Control": "no-store"})

    # codes and tokens

    async def load_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: str
    ) -> AuthorizationCode | None:
        found = self.store.code(authorization_code)
        if not found:
            return None
        client_id, grant_info, expires_at, used, family = found
        if used:
            # A code is single-use: a second exchange means it leaked, so whatever it bought goes too.
            revoked = self.store.revoke_family(family) if family else 0
            log.warning("auth: authorization code reused client=%s; revoked %d tokens", client_id, revoked)
            return None
        if client_id != client.client_id:
            return None
        return AuthorizationCode(
            code=authorization_code,
            client_id=client_id,
            expires_at=expires_at,
            resource=self.config.resource,
            **grant_info,
        )

    async def exchange_authorization_code(
        self, client: OAuthClientInformationFull, authorization_code: AuthorizationCode
    ) -> OAuthToken:
        family = secrets.token_hex(16)
        if not self.store.use_code(authorization_code.code, family):
            # Lost a race with another exchange of the same code: a replay, so the winner's tokens go too.
            found = self.store.code(authorization_code.code)
            if found and found[4]:
                self.store.revoke_family(found[4])
            log.warning("auth: authorization code reused client=%s", client.client_id)
            raise TokenError("invalid_grant", "authorization code already used")
        log.info("auth: tokens issued client=%s", client.client_id)
        return self._issue(client.client_id, family, authorization_code.scopes)

    async def load_refresh_token(self, client: OAuthClientInformationFull, refresh_token: str) -> RefreshToken | None:
        row = self.store.token(refresh_token, "refresh")
        if not row:
            return None
        if row.revoked and not self._retry(row):
            # Rotated (or revoked) refresh tokens are dead: presenting one means it leaked.
            revoked = self.store.revoke_family(row.family)
            log.warning("auth: retired refresh token reused client=%s; revoked %d tokens", row.client_id, revoked)
            return None
        if row.client_id != client.client_id or not same_url(row.resource, self.config.resource):
            return None
        return RefreshToken(
            token=refresh_token,
            client_id=row.client_id,
            scopes=row.scopes,
            expires_at=int(row.expires_at),
            resource=row.resource,
        )

    async def exchange_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]
    ) -> OAuthToken:
        row = self.store.token(refresh_token.token, "refresh")
        if not row:
            raise TokenError("invalid_grant", "refresh token does not exist")
        # Already used: only its one retry within the grace period (the client lost or raced the
        # reply) gets here, and gets another pair alongside the first (like Auth0's reuse interval).
        if not self.store.rotate_refresh(refresh_token.token) and not (
            self._retry(row) and self.store.claim_retry(refresh_token.token)
        ):
            raise TokenError("invalid_grant", "refresh token already used")
        log.info("auth: tokens refreshed client=%s", client.client_id)
        return self._issue(client.client_id, row.family, scopes)

    def _retry(self, row: TokenRow) -> bool:
        """A used-up refresh token presented again within the grace period, for the first time,
        its family still live."""
        recent = row.rotated_at is not None and time.time() - row.rotated_at <= REFRESH_GRACE
        return recent and not row.retried and self.store.family_live(row.family)

    def _issue(self, client_id: str, family: str, scopes: list[str]) -> OAuthToken:
        access, refresh = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        now, resource = time.time(), self.config.resource
        self.store.add_tokens(
            [
                (access, "access", client_id, family, scopes, resource, now + ACCESS_TTL),
                (refresh, "refresh", client_id, family, scopes, resource, now + REFRESH_TTL),
            ]
        )
        return OAuthToken(access_token=access, expires_in=ACCESS_TTL, refresh_token=refresh, scope=" ".join(scopes))

    async def load_access_token(self, token: str) -> AccessToken | None:
        row = self.store.token(token, "access")
        if not row or row.revoked or row.expires_at < time.time():
            return None
        # The SDK compares resource with this server's resource_server_url (validate_token_resource).
        return AccessToken(
            token=token, client_id=row.client_id, scopes=row.scopes, expires_at=int(row.expires_at),
            resource=row.resource,
        )  # fmt: skip

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        row = self.store.token(token.token)
        if row:
            self.store.revoke_family(row.family)
            log.info("auth: tokens revoked client=%s", row.client_id)

    async def revoke(self, request: Request) -> Response:
        """RFC 7009 /revoke, in place of the SDK's handler, whose form model requires a
        client_secret field, so public and client_secret_basic clients couldn't revoke."""
        try:
            client = await ClientAuthenticator(self).authenticate_request(request)
        except AuthenticationError as e:
            return JSONResponse({"error": "invalid_client", "error_description": e.message}, 401, headers=NO_STORE)
        token = (await request.form()).get("token")
        if not isinstance(token, str) or not token:
            return JSONResponse({"error": "invalid_request", "error_description": "token is required"}, 400,
                                headers=NO_STORE)  # fmt: skip
        row = self.store.token(token)
        if row and row.client_id == client.client_id:  # others' tokens and unknown ones: 200, per the RFC
            self.store.revoke_family(row.family)
            log.info("auth: tokens revoked client=%s", row.client_id)
        return Response(status_code=200, headers=NO_STORE)

    def install(self, app: Starlette) -> None:
        """Adds the consent page to the app and swaps in this /revoke, both with a body limit."""
        revoke = CORSMiddleware(
            RequestBodyLimitMiddleware(request_response(self.revoke), FORM_LIMIT),
            allow_origins="*",
            allow_methods=["POST", "OPTIONS"],
            allow_headers=[MCP_PROTOCOL_VERSION_HEADER],
        )
        routes = app.router.routes
        sdk = [n for n, route in enumerate(routes) if getattr(route, "path", None) == REVOCATION_PATH]
        if len(sdk) != 1:
            raise RuntimeError(f"expected the SDK's {REVOCATION_PATH} route")
        routes[sdk[0]] = Route(REVOCATION_PATH, revoke, methods=["POST", "OPTIONS"])
        consent = RequestBodyLimitMiddleware(request_response(self.consent), FORM_LIMIT)
        routes.append(Route("/consent", consent, methods=["GET", "POST"], include_in_schema=False))


# --- consent page --------------------------------------------------------------------------

STYLE = """
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1320;color:#e6e8ef;
font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(26rem,calc(100% - 2rem));padding:1.75rem;border-radius:12px;background:#171c2c;
box-shadow:0 8px 32px #0006}
h1{margin:0 0 .75rem;font-size:1.25rem}p{margin:.5rem 0}label{display:block;margin:1.25rem 0 .35rem}
input{box-sizing:border-box;width:100%;padding:.6rem .7rem;border:1px solid #333b55;border-radius:8px;
background:#0f1320;color:inherit;font:inherit}
.row{display:flex;flex-direction:row-reverse;gap:.75rem;margin-top:1.25rem}button{flex:1;padding:.6rem;border:0;border-radius:8px;
font:inherit;cursor:pointer;background:#2a3150;color:inherit}button.primary{background:#7c8cff;color:#0f1320}
.error{color:#ff8a8a}.muted{color:#9aa1b8;font-size:.9rem}
"""

FORM = """<h1>Allow access to Nexus?</h1>
<p><strong>{name}</strong> wants to use your Nexus tools: read and change projects, features,
tasks and calendar events.</p>
<p class="muted">You'll be sent back to <strong>{host}</strong>.</p>
<form method="post" action="/consent">
<input type="hidden" name="request" value="{nonce}">
<label for="passphrase">Owner passphrase</label>
<input id="passphrase" type="password" name="passphrase" autocomplete="current-password" required autofocus>
{error}
<div class="row">
<button type="submit" name="action" value="allow" class="primary">Allow</button>
<button type="submit" name="action" value="deny" formnovalidate>Deny</button>
</div>
</form>"""

EXPIRED = """<h1>This sign-in link has expired</h1>
<p>It was already used or is more than 10 minutes old. Start again from Claude.</p>"""


def _page(body: str, status: int) -> HTMLResponse:
    page = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>Nexus</title><style>{STYLE}</style></head><body><main>{body}</main></body></html>"
    )
    return HTMLResponse(
        page,
        status_code=status,
        headers={
            "Cache-Control": "no-store",
            "X-Frame-Options": "DENY",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; "
            "base-uri 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        },
    )


# --- CLI -----------------------------------------------------------------------------------


def hash_passphrase_command(ask=None, out=None) -> None:
    """Prompts for a new owner passphrase twice and prints its argon2id hash (only)."""
    ask = ask or getpass.getpass
    first = ask("New owner passphrase: ")
    if len(first) < MIN_PASSPHRASE:
        raise SystemExit(f"Use at least {MIN_PASSPHRASE} characters.")
    if not hmac.compare_digest(first.encode(), ask("Again: ").encode()):
        raise SystemExit("The two passphrases didn't match.")
    print(_hasher.hash(first), file=out or sys.stdout)


def register_client_command(
    store: Store, name: str, redirect_uris: list[str] | None, auth_method: str = "client_secret_post", out=None
) -> None:
    """Registers a client by hand (for a client that can't register itself) and prints its id and secret."""
    uris = redirect_uris or list(CLAUDE_CALLBACKS)
    public = auth_method == "none"
    for uri in uris:
        try:
            parsed = AnyUrl(uri)
        except ValidationError:
            raise SystemExit(f"not a URL: {uri}") from None
        if parsed.scheme != "https" and not allowed_redirect_uri(parsed):
            raise SystemExit(f"redirect URIs must be https (or http://localhost), not {uri}")
    info = OAuthClientInformationFull(
        client_id=secrets.token_hex(16),
        client_secret=None if public else secrets.token_hex(32),
        client_id_issued_at=int(time.time()),
        client_secret_expires_at=None if public else 0,
        client_name=name,
        redirect_uris=uris,
        token_endpoint_auth_method=auth_method,
        grant_types=["authorization_code", "refresh_token"],
        response_types=["code"],
        scope=SCOPE,
    )
    store.add_client(info, manual=True)
    print(f"Registered in {store.path}:", file=sys.stderr)
    shown = {"client_id": info.client_id, "redirect_uris": uris}
    if info.client_secret:
        shown["client_secret"] = info.client_secret
    print(json.dumps(shown, indent=2), file=out or sys.stdout)


def revoke_all_command(store: Store, out=None) -> None:
    live = store.revoke_all()
    print(
        f"Revoked {live} live token(s) in {store.path}. Connected clients have to sign in again.",
        file=out or sys.stdout,
    )
