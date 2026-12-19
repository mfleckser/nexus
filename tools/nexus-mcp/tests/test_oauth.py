"""http mode's OAuth server: metadata, registration allow-list, the consent page and lockout,
the code flow with PKCE, token expiry, rotation, reuse detection, revocation, audience, startup
checks, CLI commands, and that no secret reaches the logs. In-process against the fake API, with
time.time patched. Run from tools/nexus-mcp: venv/bin/python -m unittest discover -s tests"""

import asyncio
import base64
import hashlib
import io
import json
import logging
import secrets
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from argon2 import PasswordHasher  # noqa: E402
from starlette.requests import Request  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
from test_http import API_ENV, LIST_TOOLS, LOCAL, MCP_HEADERS, PUBLIC, QuietTestCase  # noqa: E402
from test_server import FakeApi  # noqa: E402

import oauth  # noqa: E402
import server as server_module  # noqa: E402
from oauth import AuthConfig, OAuthProvider, Store  # noqa: E402
from server import HttpSettings, build_http_app, load_auth_config, main  # noqa: E402

PASSPHRASE = "correct horse battery staple"
# Cheap argon2id parameters keep the suite fast; verification reads them from the hash.
PASSPHRASE_HASH = PasswordHasher(time_cost=1, memory_cost=64, parallelism=1).hash(PASSPHRASE)
WRONG = "Tr0ub4dor&3 guess"
ISSUER = f"https://{PUBLIC}"  # Funnel on 443: no port in any URL
RESOURCE = f"{ISSUER}/mcp"
CLAUDE = "https://claude.ai/api/mcp/auth_callback"
T0 = 1_900_000_000.0


def pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return verifier, challenge


def query(location: str) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(urlsplit(location).query).items()}


class OAuthCase(QuietTestCase):
    """An authenticated http app on the public host, with its own temp DB and a frozen clock."""

    issuer = ISSUER
    settings = HttpSettings(public_host=PUBLIC)

    def setUp(self):
        super().setUp()
        self.tmp = Path(tempfile.mkdtemp())
        self.now = T0
        clock = mock.patch("time.time", side_effect=lambda: self.now)
        clock.start()
        self.addCleanup(clock.stop)
        self.config = AuthConfig(issuer=self.issuer, passphrase_hash=PASSPHRASE_HASH, db_path=self.tmp / "auth.db")
        self.store = Store(self.config.db_path)
        self.addCleanup(self.store.close)
        self.provider = OAuthProvider(self.config, self.store)
        self.app = app = self.build_app()
        self.http = TestClient(app, base_url=LOCAL, follow_redirects=False)
        self.http.__enter__()
        self.addCleanup(self.http.__exit__, None, None, None)
        # Same app, connecting from loopback like Funnel (no lifespan: /consent doesn't need it).
        self.funnel = TestClient(app, base_url=LOCAL, follow_redirects=False, client=("127.0.0.1", 40000))

    def build_app(self):
        self.api = FakeApi()
        return build_http_app(self.api, self.settings, self.provider)

    # steps of the flow

    def register(self, redirect_uris=(CLAUDE,), **metadata):
        body = {"redirect_uris": list(redirect_uris), "client_name": "Claude", **metadata}
        return self.http.post("/register", json=body)

    def client(self, **metadata) -> dict:
        res = self.register(**metadata)
        self.assertEqual(res.status_code, 201, res.text)
        return res.json()

    def authorize(self, client: dict, challenge: str | None, **params):
        args = {"response_type": "code", "client_id": client["client_id"], "redirect_uri": client["redirect_uris"][0],
                "state": "st4te", "code_challenge_method": "S256", **params}  # fmt: skip
        if challenge:
            args["code_challenge"] = challenge
        return self.http.get("/authorize", params=args)

    def start(self, client: dict, challenge: str, **params) -> str:
        """The consent page's request nonce, after /authorize sent the browser there."""
        res = self.authorize(client, challenge, **params)
        self.assertEqual(res.status_code, 302, res.text)
        location = res.headers["location"]
        self.assertTrue(location.startswith("/consent?"), location)
        return query(location)["request"]

    def consent(self, nonce: str, passphrase: str = PASSPHRASE, action: str = "allow", ip: str | None = None):
        headers = {"x-forwarded-for": f"198.51.100.99, {ip}"} if ip else None
        data = {"request": nonce, "passphrase": passphrase, "action": action}
        if ip:  # as through Funnel: from loopback, with the real client appended to X-Forwarded-For
            return self.funnel.post("/consent", data=data, headers=headers)
        return self.http.post("/consent", data=data)

    def code(self, client: dict, challenge: str, **params) -> str:
        res = self.consent(self.start(client, challenge, **params))
        self.assertEqual(res.status_code, 303, res.text)
        return query(res.headers["location"])["code"]

    def token(self, client: dict, **data):
        body = {"client_id": client["client_id"], **data}
        if client.get("client_secret"):
            body["client_secret"] = client["client_secret"]
        return self.http.post("/token", data=body)

    def exchange(self, client: dict, code: str, verifier: str):
        return self.token(client, grant_type="authorization_code", code=code, code_verifier=verifier,
                          redirect_uri=client["redirect_uris"][0])  # fmt: skip

    def refresh(self, client: dict, refresh_token: str):
        return self.token(client, grant_type="refresh_token", refresh_token=refresh_token)

    def sign_in(self, client: dict | None = None) -> tuple[dict, dict]:
        client = client or self.client()
        verifier, challenge = pkce()
        res = self.exchange(client, self.code(client, challenge), verifier)
        self.assertEqual(res.status_code, 200, res.text)
        return client, res.json()

    def mcp(self, access_token: str | None, payload=LIST_TOOLS):
        headers = {**MCP_HEADERS, **({"authorization": f"Bearer {access_token}"} if access_token else {})}
        return self.http.post("/mcp", headers=headers, json=payload)

    def assertWorks(self, access_token):
        res = self.mcp(access_token)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(res.json()["result"]["tools"]), 14)

    def assertRefused(self, access_token):
        self.assertEqual(self.mcp(access_token).status_code, 401)


class MetadataTest(OAuthCase):
    def test_protected_resource_and_authorization_server_metadata(self):
        prm = self.http.get("/.well-known/oauth-protected-resource/mcp").json()
        self.assertEqual(prm["resource"], RESOURCE)
        self.assertEqual(prm["authorization_servers"], [ISSUER])
        self.assertEqual(prm["scopes_supported"], ["nexus"])
        meta = self.http.get("/.well-known/oauth-authorization-server").json()
        self.assertEqual(meta["issuer"], ISSUER)
        for key, path in (("authorization_endpoint", "/authorize"), ("token_endpoint", "/token"),
                          ("registration_endpoint", "/register"), ("revocation_endpoint", "/revoke")):  # fmt: skip
            self.assertEqual(meta[key], ISSUER + path)
        self.assertEqual(meta["code_challenge_methods_supported"], ["S256"])
        self.assertNotIn(":443", json.dumps([prm, meta]))

    def test_mcp_needs_a_valid_token(self):
        res = self.mcp(None)
        self.assertEqual(res.status_code, 401)
        self.assertIn(
            f'resource_metadata="{ISSUER}/.well-known/oauth-protected-resource/mcp"', res.headers["www-authenticate"]
        )
        self.assertNotIn(":443", res.headers["www-authenticate"])
        self.assertRefused("not-a-token")
        for header in ("Bearer", "Bearer ", "Basic dXNlcjpwYXNz", "token-without-scheme"):
            res = self.http.post("/mcp", headers={**MCP_HEADERS, "authorization": header}, json=LIST_TOOLS)
            self.assertEqual(res.status_code, 401, header)
        for method in ("GET", "DELETE"):  # the stream and session-end methods are behind the same check
            res = self.http.request(method, "/mcp", headers=MCP_HEADERS)
            self.assertEqual(res.status_code, 401, method)
            self.assertIn("resource_metadata=", res.headers["www-authenticate"])
        self.assertEqual(self.http.get("/healthz").status_code, 200)  # stays open
        self.assertEqual(self.api.calls, [])

    def test_scope(self):
        self.assertEqual(self.register(scope="nexus admin").json()["error"], "invalid_client_metadata")
        client = self.client()
        self.assertEqual(client["scope"], "nexus")
        res = self.authorize(client, pkce()[1], scope="admin")
        self.assertEqual(query(res.headers["location"])["error"], "invalid_scope")
        # a token without the nexus scope (none is issued; say, a stray row) can't call tools
        self.store.add_tokens([("scopeless", "access", client["client_id"], "f1", [], RESOURCE, self.now + 3600)])
        res = self.mcp("scopeless")
        self.assertEqual(res.status_code, 403)
        self.assertIn('error="insufficient_scope"', res.headers["www-authenticate"])
        self.assertEqual(self.api.calls, [])


class CustomPublicPortTest(OAuthCase):
    """NEXUS_MCP_PUBLIC_PORT other than 443: the port is part of the issuer and the token audience."""

    issuer = f"https://{PUBLIC}:10443"
    settings = HttpSettings(public_host=PUBLIC, public_port=10443)

    def test_metadata_and_audience_carry_the_port(self):
        prm = self.http.get("/.well-known/oauth-protected-resource/mcp").json()
        self.assertEqual((prm["resource"], prm["authorization_servers"]), (f"{self.issuer}/mcp", [self.issuer]))
        meta = self.http.get("/.well-known/oauth-authorization-server").json()
        self.assertEqual((meta["issuer"], meta["token_endpoint"]), (self.issuer, f"{self.issuer}/token"))
        self.assertIn(
            f'resource_metadata="{self.issuer}/.well-known/oauth-protected-resource/mcp"',
            self.mcp(None).headers["www-authenticate"],
        )
        client = self.client()
        _, challenge = pkce()
        res = self.authorize(client, challenge, resource=RESOURCE)  # the 443 URL is another resource
        self.assertEqual(query(res.headers["location"])["error"], "invalid_target")
        verifier, challenge = pkce()
        tokens = self.exchange(client, self.code(client, challenge, resource=f"{self.issuer}/mcp"), verifier).json()
        self.assertWorks(tokens["access_token"])


class RegistrationTest(OAuthCase):
    def test_redirect_uri_allow_list(self):
        for uris in (
            [CLAUDE],
            ["https://claude.com/api/mcp/auth_callback"],
            ["http://localhost:6274/oauth/callback", "http://127.0.0.1:6274/oauth/callback/debug"],
            ["http://[::1]:8080/cb"],
        ):
            self.assertEqual(self.register(uris).status_code, 201, uris)
        for uris in (
            ["https://evil.example.com/cb"],
            ["http://evil.example.com/cb"],
            ["https://claude.ai/api/mcp/other"],
            ["http://claude.ai/api/mcp/auth_callback"],
            ["https://localhost:6274/cb"],
            ["http://localhost.evil.example.com/cb"],
            ["http://user@localhost:6274/cb"],
            [CLAUDE, "https://evil.example.com/cb"],
        ):
            res = self.register(uris)
            self.assertEqual(res.status_code, 400, uris)
            self.assertEqual(res.json()["error"], "invalid_redirect_uri")

    def test_unused_registrations_are_pruned_and_capped(self):
        old = self.client()
        manual = io.StringIO()
        oauth.register_client_command(self.store, "By hand", None, out=manual)
        manual_id = json.loads(manual.getvalue())["client_id"]
        used, _ = self.sign_in()
        oauth.revoke_all_command(self.store, out=io.StringIO())  # a client that signed in once stays
        self.now += 25 * 3600
        self.client()
        self.assertIsNone(self.store.client(old["client_id"]))
        self.assertIsNotNone(self.store.client(manual_id))
        self.assertIsNotNone(self.store.client(used["client_id"]))
        with mock.patch.object(oauth, "MAX_UNUSED_CLIENTS", 2):
            flood = [self.client()["client_id"] for _ in range(3)]  # never refused: the oldest unused go
        self.assertEqual([self.store.client(c) is not None for c in flood], [False, True, True])
        self.assertIsNotNone(self.store.client(manual_id))
        self.assertIsNotNone(self.store.client(used["client_id"]))

    def test_a_flood_spares_clients_mid_sign_in(self):
        consenting, exchanging = self.client(), self.client()
        verifier, challenge = pkce()
        self.start(consenting, pkce()[1])  # consent page open
        code = self.code(exchanging, challenge)  # approved, code not yet exchanged
        with mock.patch.object(oauth, "MAX_UNUSED_CLIENTS", 2):
            for _ in range(5):
                self.client(redirect_uris=["http://localhost:1/cb"])
        self.assertIsNotNone(self.store.client(consenting["client_id"]))
        self.assertEqual(self.exchange(exchanging, code, verifier).status_code, 200)


class CodeFlowTest(OAuthCase):
    def test_full_flow(self):
        client = self.client(client_name="Claude <b>&")
        verifier, challenge = pkce()
        nonce = self.start(client, challenge, resource=RESOURCE)

        page = self.http.get("/consent", params={"request": nonce})
        self.assertEqual(page.status_code, 200)
        self.assertIn("Claude &lt;b&gt;&amp;", page.text)
        self.assertIn("claude.ai", page.text)
        self.assertEqual(page.headers["x-frame-options"], "DENY")
        self.assertIn("frame-ancestors 'none'", page.headers["content-security-policy"])
        self.assertEqual(page.headers["cache-control"], "no-store")
        self.assertLess(page.text.index('value="allow"'), page.text.index('value="deny"'))  # Enter = Allow

        res = self.consent(nonce)
        self.assertEqual(res.status_code, 303)
        self.assertTrue(res.headers["location"].startswith(CLAUDE + "?"))
        result = query(res.headers["location"])
        self.assertEqual(result["state"], "st4te")
        self.assertEqual(result["iss"], self.http.get("/.well-known/oauth-authorization-server").json()["issuer"])

        tokens = self.exchange(client, result["code"], verifier)
        self.assertEqual(tokens.status_code, 200, tokens.text)
        tokens = tokens.json()
        self.assertEqual((tokens["token_type"], tokens["expires_in"], tokens["scope"]), ("Bearer", 3600, "nexus"))
        self.assertNotEqual(tokens["access_token"], tokens["refresh_token"])
        self.assertWorks(tokens["access_token"])

        call = {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "list_projects", "arguments": {}}}
        with self.assertLogs("nexus-mcp", "INFO") as logs:
            self.assertEqual(self.mcp(tokens["access_token"], call).status_code, 200)
        self.assertEqual(logs.output, [f"INFO:nexus-mcp:tool=list_projects client={client['client_id']} status=ok"])
        self.assertEqual(self.api.calls[-1][:2], ("GET", "/projects"))

        # only hashes are stored
        raw = self.config.db_path.read_bytes()
        for secret in (tokens["access_token"], tokens["refresh_token"], result["code"], nonce):
            self.assertNotIn(secret.encode(), raw)

    def test_public_client(self):
        client = self.client(token_endpoint_auth_method="none")
        self.assertNotIn("client_secret", client)
        self.assertWorks(self.sign_in(client)[1]["access_token"])

    def test_pkce_is_required(self):
        client = self.client()
        res = self.authorize(client, None)  # no challenge: the error goes back to the client
        self.assertEqual(query(res.headers["location"])["error"], "invalid_request")
        _, challenge = pkce()
        res = self.authorize(client, challenge, code_challenge_method="plain")
        self.assertEqual(query(res.headers["location"])["error"], "invalid_request")

        verifier, challenge = pkce()
        code = self.code(client, challenge)
        wrong = self.exchange(client, code, pkce()[0])
        self.assertEqual((wrong.status_code, wrong.json()["error"]), (400, "invalid_grant"))
        missing = self.token(client, grant_type="authorization_code", code=code, redirect_uri=CLAUDE)
        self.assertEqual((missing.status_code, missing.json()["error"]), (400, "invalid_request"))
        self.assertEqual(self.exchange(client, code, verifier).status_code, 200)

    def test_code_expires_after_60_seconds(self):
        client = self.client()
        verifier, challenge = pkce()
        code = self.code(client, challenge)
        self.now += 61
        res = self.exchange(client, code, verifier)
        self.assertEqual((res.status_code, res.json()["error"]), (400, "invalid_grant"))

    def test_code_is_single_use_and_a_replay_revokes_its_tokens(self):
        client = self.client()
        verifier, challenge = pkce()
        code = self.code(client, challenge)
        tokens = self.exchange(client, code, verifier).json()
        self.assertWorks(tokens["access_token"])
        with self.assertLogs("nexus-mcp", "WARNING"):
            replay = self.exchange(client, code, verifier)
        self.assertEqual((replay.status_code, replay.json()["error"]), (400, "invalid_grant"))
        self.assertRefused(tokens["access_token"])
        self.assertEqual(self.refresh(client, tokens["refresh_token"]).status_code, 400)

    def test_losing_a_concurrent_exchange_revokes_the_winners_tokens(self):
        client = self.client()
        info = self.store.client(client["client_id"])
        code = self.code(client, pkce()[1])

        async def race():
            first = await self.provider.load_authorization_code(info, code)
            second = await self.provider.load_authorization_code(info, code)  # both before either exchanges
            tokens = await self.provider.exchange_authorization_code(info, first)
            with self.assertRaises(oauth.TokenError), self.assertLogs("nexus-mcp", "WARNING"):
                await self.provider.exchange_authorization_code(info, second)
            return tokens

        tokens = asyncio.run(race())
        self.assertRefused(tokens.access_token)

    def test_redirect_uri_must_be_registered_and_match_at_the_token_endpoint(self):
        first, second = "http://localhost:6274/oauth/callback", "http://localhost:6274/oauth/callback/debug"
        client = self.client(redirect_uris=[first, second])
        _, challenge = pkce()
        stray = self.authorize(client, challenge, redirect_uri="http://localhost:6274/elsewhere")
        self.assertEqual(stray.status_code, 400)  # an error page, not a redirect to an unregistered URI
        self.assertNotIn("location", stray.headers)

        verifier, challenge = pkce()
        code = self.code(client, challenge)  # authorized with the first URI
        res = self.token(client, grant_type="authorization_code", code=code, code_verifier=verifier,
                         redirect_uri=second)  # fmt: skip
        self.assertEqual((res.status_code, res.json()["error"]), (400, "invalid_request"))
        self.assertEqual(self.exchange(client, code, verifier).status_code, 200)

    def test_code_belongs_to_its_client(self):
        client, other = self.client(), self.client()
        verifier, challenge = pkce()
        code = self.code(client, challenge)
        self.assertEqual(self.exchange(other, code, verifier).status_code, 400)
        self.assertEqual(self.exchange(client, code, verifier).status_code, 200)

    def test_audience(self):
        client = self.client()
        _, challenge = pkce()
        res = self.authorize(client, challenge, resource="https://other.example.com/mcp")
        self.assertEqual(query(res.headers["location"])["error"], "invalid_target")
        self.start(client, challenge, resource=f"https://{PUBLIC.upper()}:443/mcp/")  # same URL, spelled differently

        # a token bound to another resource (say, from a local test run on the same DB) is refused
        self.store.add_tokens([("foreign", "access", client["client_id"], "f1", ["nexus"],
                                "http://localhost:5002/mcp", self.now + 3600)])  # fmt: skip
        self.assertRefused("foreign")
        self.store.add_tokens([("ours", "access", client["client_id"], "f2", ["nexus"], RESOURCE, self.now + 3600)])
        self.assertWorks("ours")
        # and a refresh token bound to another resource can't be swapped for one of ours
        self.store.add_tokens([("foreign-refresh", "refresh", client["client_id"], "f3", ["nexus"],
                                "http://localhost:5002/mcp", self.now + 3600)])  # fmt: skip
        res = self.refresh(client, "foreign-refresh")
        self.assertEqual((res.status_code, res.json()["error"]), (400, "invalid_grant"))


class TokenLifecycleTest(OAuthCase):
    def test_access_token_expires_after_an_hour(self):
        client, tokens = self.sign_in()
        self.now += 3599
        self.assertWorks(tokens["access_token"])
        self.now += 2
        self.assertRefused(tokens["access_token"])
        fresh = self.refresh(client, tokens["refresh_token"])
        self.assertEqual(fresh.status_code, 200, fresh.text)
        self.assertWorks(fresh.json()["access_token"])

    def test_refresh_rotates_and_reuse_revokes_the_family(self):
        client, first = self.sign_in()
        _, other_sign_in = self.sign_in(client)
        second = self.refresh(client, first["refresh_token"]).json()
        self.assertNotEqual(second["refresh_token"], first["refresh_token"])
        self.assertRefused(first["access_token"])  # the rotated pair is retired
        self.assertWorks(second["access_token"])
        third = self.refresh(client, second["refresh_token"]).json()
        self.assertWorks(third["access_token"])

        self.now += 61  # past the retry grace period
        with self.assertLogs("nexus-mcp", "WARNING") as logs:
            reuse = self.refresh(client, first["refresh_token"])
        self.assertEqual((reuse.status_code, reuse.json()["error"]), (400, "invalid_grant"))
        self.assertIn("refresh token reused", logs.output[0])
        self.assertRefused(third["access_token"])
        self.assertEqual(self.refresh(client, third["refresh_token"]).status_code, 400)
        self.assertWorks(other_sign_in["access_token"])  # another sign-in is its own family

    def test_a_refresh_retried_within_a_minute_gets_another_pair(self):
        client, first = self.sign_in()
        second = self.refresh(client, first["refresh_token"]).json()
        self.now += 59
        retry = self.refresh(client, first["refresh_token"])  # say the reply to the first refresh was lost
        self.assertEqual(retry.status_code, 200, retry.text)
        retry = retry.json()
        self.assertWorks(retry["access_token"])
        self.assertWorks(second["access_token"])
        self.assertEqual(self.refresh(client, retry["refresh_token"]).status_code, 200)
        self.now += 2
        self.assertEqual(self.refresh(client, first["refresh_token"]).status_code, 400)
        self.assertRefused(second["access_token"])  # reuse after the grace period revokes the family

    def test_only_one_retry(self):
        client, first = self.sign_in()
        second = self.refresh(client, first["refresh_token"]).json()
        retry = self.refresh(client, first["refresh_token"]).json()
        with self.assertLogs("nexus-mcp", "WARNING"):
            again = self.refresh(client, first["refresh_token"])  # a replay, not a lost reply
        self.assertEqual(again.status_code, 400)
        self.assertRefused(second["access_token"])
        self.assertRefused(retry["access_token"])

    def test_no_retry_grace_once_revoked(self):
        client, tokens = self.sign_in()
        second = self.refresh(client, tokens["refresh_token"]).json()
        self.http.post("/revoke", data={"token": second["access_token"], "client_id": client["client_id"],
                                        "client_secret": client["client_secret"]})  # fmt: skip
        self.assertEqual(self.refresh(client, tokens["refresh_token"]).status_code, 400)

    def test_refresh_token_lasts_30_days_from_each_rotation(self):
        client, tokens = self.sign_in()
        self.now += 29 * 86400
        tokens = self.refresh(client, tokens["refresh_token"]).json()
        self.now += 29 * 86400
        tokens = self.refresh(client, tokens["refresh_token"]).json()
        self.now += 30 * 86400 + 1
        res = self.refresh(client, tokens["refresh_token"])
        self.assertEqual((res.status_code, res.json()["error"]), (400, "invalid_grant"))

    def test_refresh_token_belongs_to_its_client(self):
        _, tokens = self.sign_in()
        self.assertEqual(self.refresh(self.client(), tokens["refresh_token"]).status_code, 400)

    def test_revocation_endpoint(self):
        client, tokens = self.sign_in()
        _, other = self.sign_in(client)
        res = self.http.post("/revoke", data={"token": tokens["access_token"], "client_id": client["client_id"],
                                              "client_secret": client["client_secret"]})  # fmt: skip
        self.assertEqual(res.status_code, 200)
        self.assertRefused(tokens["access_token"])
        self.assertEqual(self.refresh(client, tokens["refresh_token"]).status_code, 400)
        self.assertWorks(other["access_token"])
        res = self.http.post("/revoke", data={"token": other["refresh_token"], "client_id": client["client_id"],
                                              "client_secret": client["client_secret"]})  # fmt: skip
        self.assertEqual(res.status_code, 200)
        self.assertRefused(other["access_token"])

    def test_public_and_basic_clients_can_revoke(self):
        public, tokens = self.sign_in(self.client(token_endpoint_auth_method="none"))
        res = self.http.post("/revoke", data={"token": tokens["access_token"], "client_id": public["client_id"]})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertRefused(tokens["access_token"])

        basic = self.client(token_endpoint_auth_method="client_secret_basic")
        verifier, challenge = pkce()
        code = self.code(basic, challenge)
        auth = (basic["client_id"], basic["client_secret"])
        grant = {"grant_type": "authorization_code", "code": code, "code_verifier": verifier, "redirect_uri": CLAUDE}
        tokens = self.http.post("/token", auth=auth, data={**grant, "client_id": basic["client_id"]})
        self.assertEqual(tokens.status_code, 200, tokens.text)
        tokens = tokens.json()
        res = self.http.post(
            "/revoke", auth=auth, data={"token": tokens["refresh_token"], "client_id": basic["client_id"]}
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertRefused(tokens["access_token"])

    def test_revoke_checks_the_client(self):
        client, tokens = self.sign_in()
        other = self.client()
        res = self.http.post("/revoke", data={"token": tokens["access_token"], "client_id": client["client_id"],
                                              "client_secret": "wrong"})  # fmt: skip
        self.assertEqual(res.status_code, 401)
        res = self.http.post("/revoke", data={"token": tokens["access_token"], "client_id": other["client_id"],
                                              "client_secret": other["client_secret"]})  # fmt: skip
        self.assertEqual(res.status_code, 200)  # someone else's token: ignored
        self.assertWorks(tokens["access_token"])
        res = self.http.post(
            "/revoke", data={"client_id": client["client_id"], "client_secret": client["client_secret"]}
        )
        self.assertEqual(res.status_code, 400)

    def test_revoke_all_command(self):
        """Run as the CLI is on the Pi: its own process (here, its own DB connection) beside the
        running server, which sees the change on the next request."""
        client, first = self.sign_in()
        _, second = self.sign_in()
        out = io.StringIO()
        with mock.patch("sys.stdout", out), mock.patch("sys.stderr", io.StringIO()):
            main({"NEXUS_MCP_DB": str(self.config.db_path)}, ["revoke-all"])
        self.assertIn("Revoked 4 live token(s)", out.getvalue())
        for tokens in (first, second):
            self.assertRefused(tokens["access_token"])
            self.assertEqual(self.refresh(client, tokens["refresh_token"]).status_code, 400)
        self.assertWorks(self.sign_in(client)[1]["access_token"])  # signing in again works


class ConsentTest(OAuthCase):
    def test_wrong_passphrase_keeps_the_request_and_deny_ends_it(self):
        client = self.client()
        nonce = self.start(client, pkce()[1])
        with self.assertLogs("nexus-mcp", "WARNING"):
            wrong = self.consent(nonce, "nope")
        self.assertEqual(wrong.status_code, 401)
        self.assertIn("Wrong passphrase", wrong.text)
        denied = self.consent(nonce, action="deny")
        self.assertEqual(denied.status_code, 303)
        self.assertEqual(query(denied.headers["location"]), {"error": "access_denied", "state": "st4te", "iss": ISSUER})
        self.assertEqual(self.consent(nonce).status_code, 400)  # single use

    def test_one_passphrase_check_at_a_time(self):
        client = self.client()
        nonce = self.start(client, pkce()[1])
        self.provider._verifying = True  # another check in flight
        busy = self.consent(nonce)
        self.assertEqual(busy.status_code, 429)
        self.assertIn("being checked", busy.text)
        self.provider._verifying = False
        self.assertEqual(self.consent(nonce).status_code, 303)

    def test_bodies_and_passphrases_are_capped(self):
        nonce = self.start(self.client(), pkce()[1])
        big = self.http.post("/consent", data={"request": nonce, "passphrase": "x" * 20_000, "action": "allow"})
        self.assertEqual(big.status_code, 413)
        with self.assertLogs("nexus-mcp", "WARNING"):
            long = self.consent(nonce, PASSPHRASE + "x" * 1024)
        self.assertEqual(long.status_code, 401)

    def test_pending_requests_are_capped_overall(self):
        client = self.client()
        with mock.patch.object(oauth, "MAX_PENDING", 3):
            nonces = [self.start(client, pkce()[1]) for _ in range(4)]
        self.assertEqual(self.http.get("/consent", params={"request": nonces[0]}).status_code, 400)
        self.assertEqual(self.consent(nonces[-1]).status_code, 303)

    def test_pending_requests_are_capped_per_client(self):
        owner, other = self.client(), self.client(redirect_uris=["http://localhost:1/cb"])
        tabs = [self.start(owner, pkce()[1]) for _ in range(oauth.MAX_PENDING_PER_CLIENT)]
        for nonce in tabs:  # up to the cap, all stay open
            self.assertEqual(self.http.get("/consent", params={"request": nonce}).status_code, 200)
        mine = self.start(owner, pkce()[1])
        self.assertEqual(self.http.get("/consent", params={"request": tabs[0]}).status_code, 400)
        self.assertEqual(self.http.get("/consent", params={"request": tabs[1]}).status_code, 200)
        flood = [self.start(other, pkce()[1]) for _ in range(oauth.MAX_PENDING_PER_CLIENT + 1)]
        self.assertEqual(self.http.get("/consent", params={"request": flood[0]}).status_code, 400)
        self.assertEqual(self.http.get("/consent", params={"request": flood[-1]}).status_code, 200)
        self.assertEqual(self.consent(mine).status_code, 303)

    def test_request_is_single_use_and_expires(self):
        client = self.client()
        nonce = self.start(client, pkce()[1])
        self.assertEqual(self.consent(nonce).status_code, 303)
        self.assertEqual(self.consent(nonce).status_code, 400)
        self.assertEqual(self.http.get("/consent", params={"request": nonce}).status_code, 400)
        late = self.start(client, pkce()[1])
        self.now += 601
        self.assertEqual(self.consent(late).status_code, 400)
        self.assertEqual(self.http.get("/consent").status_code, 400)
        self.assertEqual(self.http.post("/consent", data={"passphrase": PASSPHRASE}).status_code, 400)

    def test_lockout_per_ip(self):
        client = self.client()
        nonce = self.start(client, pkce()[1])
        attacker, owner = "203.0.113.5", "192.0.2.10"
        for _ in range(4):
            self.assertEqual(self.consent(nonce, "guess", ip=attacker).status_code, 401)
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip=owner).status_code, 303)  # resets global
        self.assertEqual(self.consent(nonce, "guess", ip=attacker).status_code, 401)  # attacker's 5th
        locked = self.consent(nonce, ip=attacker)  # even the right passphrase
        self.assertEqual(locked.status_code, 429)
        self.assertIn("Try again in 15 min", locked.text)
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip=owner).status_code, 303)
        self.now += 15 * 60 + 1
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip=attacker).status_code, 303)

    def test_lockout_global(self):
        client = self.client()
        nonce = self.start(client, pkce()[1])
        with self.assertLogs("nexus-mcp", "WARNING") as logs:
            for n in range(5):
                self.assertEqual(self.consent(nonce, "guess", ip=f"203.0.113.{n}").status_code, 401)
        self.assertIn("consent locked for 15 minutes", logs.output[-1])
        self.assertEqual(self.consent(nonce, ip="192.0.2.10").status_code, 429)
        self.now += 14 * 60
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip="192.0.2.10").status_code, 429)
        self.now += 61
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip="192.0.2.10").status_code, 303)

    def test_forwarded_for_from_a_direct_peer_cant_dodge_the_ip_lock(self):
        """X-Forwarded-For counts only from loopback (Funnel): a caller reaching the port directly
        can't spread guesses over made-up addresses."""
        client = self.client()
        nonces = [self.start(client, pkce()[1])]

        def guess(n, passphrase="guess"):  # self.http's peer is "testclient", not loopback
            data = {"request": nonces[-1], "passphrase": passphrase, "action": "allow"}
            return self.http.post("/consent", data=data, headers={"x-forwarded-for": f"203.0.113.{n}"})

        for n in range(4):
            self.assertEqual(guess(n).status_code, 401)
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip="192.0.2.10").status_code, 303)  # resets global
        self.assertEqual(guess(4).status_code, 401)  # the peer's 5th, under yet another address
        self.assertEqual(guess(5, PASSPHRASE).status_code, 429)
        self.assertEqual(self.consent(self.start(client, pkce()[1]), ip="192.0.2.10").status_code, 303)

        self.now += 15 * 60 + 1  # the lock lifts, and the count starts over
        nonces.append(self.start(client, pkce()[1]))
        self.assertEqual(guess(6).status_code, 401)
        self.assertEqual(guess(7, PASSPHRASE).status_code, 303)

    def test_failures_older_than_the_window_are_forgotten(self):
        client = self.client()
        nonce = self.start(client, pkce()[1])
        for _ in range(4):
            self.consent(nonce, "guess", ip="203.0.113.5")
        self.now += 15 * 60 + 1
        nonce = self.start(client, pkce()[1])
        self.assertEqual(self.consent(nonce, "guess", ip="203.0.113.5").status_code, 401)
        self.assertEqual(self.consent(nonce, ip="203.0.113.5").status_code, 303)

    def test_client_ip(self):
        def request(peer, *forwarded):
            headers = [(b"x-forwarded-for", value.encode()) for value in forwarded]
            return Request({"type": "http", "client": (peer, 1234), "headers": headers})

        self.assertEqual(oauth.client_ip(request("127.0.0.1", "1.1.1.1, 203.0.113.5")), "203.0.113.5")
        self.assertEqual(oauth.client_ip(request("::1", "203.0.113.5")), "203.0.113.5")
        self.assertEqual(oauth.client_ip(request("127.0.0.1", "1.1.1.1", "203.0.113.5")), "203.0.113.5")
        self.assertEqual(oauth.client_ip(request("127.0.0.1")), "127.0.0.1")
        self.assertEqual(oauth.client_ip(request("192.0.2.1", "203.0.113.5")), "192.0.2.1")  # not from the proxy


class SecretsTest(OAuthCase):
    def test_secrets_never_reach_the_logs_or_pages(self):
        # Everything the server side logs (httpx2 is the test's own client, which logs its URLs).
        for name in ("mcp", "nexus-mcp", "uvicorn", "starlette"):
            logger = logging.getLogger(name)
            self.addCleanup(logger.setLevel, logger.level)
            logger.setLevel(logging.DEBUG)
        with self.assertLogs(None, "DEBUG") as logs:
            client = self.client()
            verifier, challenge = pkce()
            nonce = self.start(client, challenge)
            pages = [self.http.get("/consent", params={"request": nonce}).text, self.consent(nonce, WRONG).text]
            res = self.consent(nonce)
            code = query(res.headers["location"])["code"]
            tokens = self.exchange(client, code, verifier).json()
            self.mcp(tokens["access_token"], {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                                              "params": {"name": "list_projects", "arguments": {}}})  # fmt: skip
            fresh = self.refresh(client, tokens["refresh_token"]).json()
            self.refresh(client, tokens["refresh_token"])  # reuse
            logging.getLogger("nexus-mcp").info("marker")
        text = "\n".join(logs.output)
        self.assertIn("marker", text)
        secrets_ = [PASSPHRASE, WRONG, PASSPHRASE_HASH, client["client_secret"], code, verifier, nonce,
                    tokens["access_token"], tokens["refresh_token"], fresh["access_token"], fresh["refresh_token"],
                    API_ENV["NEXUS_API_TOKEN"]]  # fmt: skip
        for secret in secrets_:
            self.assertNotIn(secret, text)
        for page in pages:
            self.assertNotIn(PASSPHRASE_HASH, page)
            self.assertNotIn(PASSPHRASE, page)
        self.assertNotIn(PASSPHRASE_HASH, repr(self.config))


class LocalAuthTest(OAuthCase):
    """NEXUS_MCP_LOCAL_AUTH: the same flow for http://localhost:<port> (MCP Inspector)."""

    issuer = "http://localhost:5002"

    def test_inspector_flow(self):
        client = self.client(redirect_uris=["http://localhost:6274/oauth/callback"], token_endpoint_auth_method="none")
        verifier, challenge = pkce()
        code = self.code(client, challenge, resource="http://localhost:5002/mcp")
        tokens = self.exchange(client, code, verifier).json()
        self.assertWorks(tokens["access_token"])
        prm = self.http.get("/.well-known/oauth-protected-resource/mcp").json()
        self.assertEqual(prm["resource"], "http://localhost:5002/mcp")


class StartupTest(QuietTestCase):
    def setUp(self):
        super().setUp()
        self.tmp = Path(tempfile.mkdtemp())
        self.env = {**API_ENV, "NEXUS_MCP_TRANSPORT": "http", "NEXUS_MCP_OWNER_PASSPHRASE_HASH": PASSPHRASE_HASH,
                    "NEXUS_MCP_DB": str(self.tmp / "auth.db")}  # fmt: skip

    def config(self, **env):
        merged = {**self.env, **env}
        return load_auth_config(merged, HttpSettings.from_env(merged))

    def test_issuer(self):
        config = self.config(NEXUS_MCP_PUBLIC_HOST=PUBLIC)
        self.assertEqual((config.issuer, config.resource), (ISSUER, RESOURCE))
        self.assertEqual(config.db_path, self.tmp / "auth.db")
        custom = self.config(NEXUS_MCP_PUBLIC_HOST=PUBLIC, NEXUS_MCP_PUBLIC_PORT="10443")
        self.assertEqual((custom.issuer, custom.resource), (f"https://{PUBLIC}:10443", f"https://{PUBLIC}:10443/mcp"))
        local = self.config(NEXUS_MCP_LOCAL_AUTH="1", NEXUS_MCP_PORT="5065")
        self.assertEqual(local.resource, "http://localhost:5065/mcp")

    def test_refusals(self):
        with self.assertRaisesRegex(SystemExit, "NEXUS_MCP_PUBLIC_HOST.*NEXUS_MCP_LOCAL_AUTH"):
            self.config()
        with self.assertRaisesRegex(SystemExit, "unset NEXUS_MCP_PUBLIC_HOST"):
            self.config(NEXUS_MCP_PUBLIC_HOST=PUBLIC, NEXUS_MCP_LOCAL_AUTH="1")
        with self.assertRaisesRegex(SystemExit, "hash-passphrase"):
            self.config(NEXUS_MCP_PUBLIC_HOST=PUBLIC, NEXUS_MCP_OWNER_PASSPHRASE_HASH="")
        argon2i = PasswordHasher(time_cost=1, memory_cost=64, parallelism=1, type=oauth.Type.I).hash(PASSPHRASE)
        for bad in ("hunter2hunter2", argon2i, "$2b$12$abcdefghijklmnopqrstuv"):
            with self.assertRaisesRegex(SystemExit, "not an argon2id hash") as raised:
                self.config(NEXUS_MCP_PUBLIC_HOST=PUBLIC, NEXUS_MCP_OWNER_PASSPHRASE_HASH=bad)
            self.assertNotIn(bad, str(raised.exception))
        with self.assertRaisesRegex(SystemExit, "outside the repo"):
            self.config(NEXUS_MCP_PUBLIC_HOST=PUBLIC, NEXUS_MCP_DB=str(oauth.REPO_ROOT / "auth.db"))

    def test_stdio_needs_no_oauth_dependencies(self):
        code = ("import sys; sys.modules['argon2'] = None; sys.path.insert(0, sys.argv[1]); import server; "
                "assert 'oauth' not in sys.modules")  # fmt: skip
        done = subprocess.run([sys.executable, "-c", code, str(Path(server_module.__file__).parent)],
                              capture_output=True, text=True)  # fmt: skip
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_db_path_default_expands_home(self):
        with mock.patch.dict("os.environ", {"HOME": str(self.tmp)}):
            path = oauth.load_db_path({})
        self.assertEqual(path, self.tmp / ".local/share/nexus-mcp/auth.db")

    def test_http_serves_with_auth(self):
        with mock.patch("uvicorn.run") as serve:
            main({**self.env, "NEXUS_MCP_PUBLIC_HOST": PUBLIC})
        serve.assert_called_once()
        app, kwargs = serve.call_args.args[0], serve.call_args.kwargs
        self.assertEqual((kwargs["host"], kwargs["port"], kwargs["proxy_headers"]), ("127.0.0.1", 5002, False))
        self.assertTrue((self.tmp / "auth.db").exists())
        self.assertEqual((self.tmp / "auth.db").stat().st_mode & 0o777, 0o600)
        with TestClient(app, base_url=LOCAL) as c:
            self.assertEqual(c.post("/mcp", headers=MCP_HEADERS, json=LIST_TOOLS).status_code, 401)
            self.assertEqual(c.get("/.well-known/oauth-protected-resource/mcp").json()["resource"], RESOURCE)

    def test_unauthenticated_dev_mode_still_needs_no_hash(self):
        env = {**API_ENV, "NEXUS_MCP_TRANSPORT": "http", "NEXUS_MCP_ALLOW_UNAUTHENTICATED": "1"}
        with mock.patch("uvicorn.run") as serve:
            main(env)
        with TestClient(serve.call_args.args[0], base_url=LOCAL) as c:
            self.assertEqual(c.post("/mcp", headers=MCP_HEADERS, json=LIST_TOOLS).status_code, 200)
        with self.assertRaisesRegex(SystemExit, "local testing only"):
            main({**env, "NEXUS_MCP_OWNER_PASSPHRASE_HASH": PASSPHRASE_HASH, "NEXUS_MCP_PUBLIC_HOST": PUBLIC})


class CommandTest(QuietTestCase):
    def setUp(self):
        super().setUp()
        self.tmp = Path(tempfile.mkdtemp())
        self.env = {"NEXUS_MCP_DB": str(self.tmp / "auth.db")}

    def run_main(self, *argv, env=None) -> str:
        out = io.StringIO()
        with mock.patch("sys.stdout", out), mock.patch("sys.stderr", io.StringIO()):
            main(self.env if env is None else env, list(argv))
        return out.getvalue()

    def test_hash_passphrase(self):
        with mock.patch("getpass.getpass", side_effect=[PASSPHRASE, PASSPHRASE]):
            printed = self.run_main("hash-passphrase").strip()
        self.assertTrue(printed.startswith("$argon2id$"))
        self.assertNotIn(PASSPHRASE, printed)
        self.assertTrue(oauth.verify_passphrase(printed, PASSPHRASE))
        self.assertFalse(oauth.verify_passphrase(printed, PASSPHRASE + "!"))
        self.assertEqual(oauth.check_passphrase_hash(printed), printed)
        with mock.patch("getpass.getpass", side_effect=["short", "short"]), self.assertRaisesRegex(SystemExit, "12"):
            self.run_main("hash-passphrase")
        with (
            mock.patch("getpass.getpass", side_effect=[PASSPHRASE, PASSPHRASE + "x"]),
            self.assertRaisesRegex(SystemExit, "didn't match"),
        ):
            self.run_main("hash-passphrase")

    def test_register_client(self):
        shown = json.loads(self.run_main("register-client"))
        self.assertEqual(shown["redirect_uris"], list(oauth.CLAUDE_CALLBACKS))
        store = Store(self.tmp / "auth.db")
        self.addCleanup(store.close)
        client = store.client(shown["client_id"])
        self.assertEqual((client.client_name, client.client_secret), ("Claude", shown["client_secret"]))
        self.assertEqual(client.scope, "nexus")

        args = ["--auth-method", "none", "--name", "Mine", "--redirect-uri", "https://example.com/cb"]
        public = json.loads(self.run_main("register-client", *args))
        self.assertNotIn("client_secret", public)
        self.assertEqual(store.client(public["client_id"]).token_endpoint_auth_method, "none")
        basic = json.loads(self.run_main("register-client", "--auth-method", "client_secret_basic"))
        self.assertEqual(store.client(basic["client_id"]).token_endpoint_auth_method, "client_secret_basic")
        self.assertIn("client_secret", basic)
        for bad in ("http://example.com/cb", "not a url"):
            with self.assertRaises(SystemExit):
                self.run_main("register-client", "--redirect-uri", bad)

    def test_revoke_all(self):
        with self.assertRaisesRegex(SystemExit, "No auth database at"):  # e.g. run with sudo: ~ is /root
            self.run_main("revoke-all")
        self.assertFalse((self.tmp / "auth.db").exists())
        Store(self.tmp / "auth.db").close()
        self.assertIn(f"Revoked 0 live token(s) in {self.tmp / 'auth.db'}", self.run_main("revoke-all"))

    def test_commands_find_the_db_in_dotenv(self):
        with mock.patch("server.read_dotenv", return_value={"NEXUS_MCP_DB": str(self.tmp / "from-dotenv.db")}):
            self.run_main("register-client", env={})
        self.assertTrue((self.tmp / "from-dotenv.db").exists())

    def test_no_command_serves(self):
        with mock.patch("server.load_transport", return_value="stdio"), mock.patch("server.build_server") as build:
            main(dict(API_ENV), [])
        build.return_value.run.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
