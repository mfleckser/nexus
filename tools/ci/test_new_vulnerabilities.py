"""new_vulnerabilities.py against a fake OSV: what fails, what doesn't, and outages."""

import contextlib
import io
import json
import unittest
import urllib.error
from unittest import mock

import new_vulnerabilities as nv

LOCK = "package-lock.json"


def packages(**versions: str) -> set[nv.Package]:
    return {nv.Package(LOCK, "npm", name, v) for name, v in versions.items()}


def http_error(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("https://osv", code, "nope", {}, io.BytesIO())


class CheckTest(unittest.TestCase):
    """check() with `vulns`: {(package, version): {vulnerability id: severity}}."""

    def run_check(self, base, head, vulns, details=None):
        ratings = {i: s for found in vulns.values() for i, s in found.items()}

        def osv(path, body=None):
            if body is None:
                vuln_id = path.removeprefix("/vulns/")
                if vuln_id == "GHSA-missing":
                    raise nv.NotFound
                extra = (details or {}).get(vuln_id, {})
                rating = {"severity": ratings.get(vuln_id)}
                return {"id": vuln_id, "database_specific": rating, **extra}
            found = [
                vulns.get((q["package"]["name"], q["version"]), {})
                for q in body["queries"]
            ]
            return {"results": [{"vulns": [{"id": i} for i in f]} for f in found]}

        at = {"base": base, "HEAD": head}
        out = io.StringIO()
        with (
            mock.patch.object(nv, "packages_at", at.get),
            mock.patch.object(nv, "osv", osv),
            contextlib.redirect_stdout(out),
        ):
            return nv.check("base"), out.getvalue()

    def test_new_high_fails(self):
        code, out = self.run_check(
            packages(a="1"), packages(a="1", b="1"), {("b", "1"): {"GHSA-1": "HIGH"}}
        )
        self.assertEqual(code, 1)
        self.assertIn("HIGH b 1", out)

    def test_existing_only_noticed(self):
        vulns = {("a", "1"): {"GHSA-1": "CRITICAL"}}
        code, out = self.run_check(packages(a="1"), packages(a="1", b="1"), vulns)
        self.assertEqual(code, 0)
        self.assertIn("::notice title=Already in the base (not failing)::a 1", out)

    def test_new_moderate_only_noticed(self):
        vulns = {("b", "1"): {"GHSA-1": "MODERATE"}}
        code, out = self.run_check(packages(a="1"), packages(b="1"), vulns)
        self.assertEqual(code, 0)
        self.assertIn("New, below high", out)

    def test_bump_fails_only_on_vulnerabilities_it_adds(self):
        old, both = {"GHSA-1": "HIGH"}, {"GHSA-1": "HIGH", "GHSA-2": "HIGH"}
        for after, code in ((old, 0), (both, 1)):
            vulns = {("a", "1"): old, ("a", "2"): after}
            with self.subTest(after=after):
                got, _ = self.run_check(packages(a="1"), packages(a="2"), vulns)
                self.assertEqual(got, code)

    def test_malware_and_unrated_fail(self):
        for vuln_id in ("MAL-1", "PYSEC-1"):
            with self.subTest(vuln_id):
                vulns = {("b", "1"): {vuln_id: None}}
                code, _ = self.run_check(packages(a="1"), packages(b="1"), vulns)
                self.assertEqual(code, 1)

    def test_unrated_with_an_alias_osv_lacks_fails(self):
        code, _ = self.run_check(
            packages(a="1"),
            packages(b="1"),
            {("b", "1"): {"PYSEC-1": None}},
            {"PYSEC-1": {"aliases": ["GHSA-missing"]}},
        )
        self.assertEqual(code, 1)

    def test_rating_comes_from_the_github_alias(self):
        code, _ = self.run_check(
            packages(a="1"),
            packages(b="1"),
            {("b", "1"): {"PYSEC-1": None}, ("z", "1"): {"GHSA-1": "LOW"}},
            {"PYSEC-1": {"aliases": ["CVE-1", "GHSA-1"]}},
        )
        self.assertEqual(code, 0)


class ServiceTest(unittest.TestCase):
    def call(self, *answers):
        with (
            mock.patch("urllib.request.urlopen", side_effect=answers) as urlopen,
            mock.patch("time.sleep"),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            try:
                return nv.osv("/x"), urlopen.call_count
            except (nv.ServiceError, RuntimeError) as e:
                return type(e), urlopen.call_count

    def test_retries_then_blames_the_service(self):
        ok = io.BytesIO(b'{"a": 1}')
        down = urllib.error.URLError("refused")
        self.assertEqual(self.call(http_error(503), down, ok), ({"a": 1}, 3))
        for error in (http_error(503), http_error(429), down, TimeoutError()):
            with self.subTest(error=error):
                self.assertEqual(self.call(*[error] * 5), (nv.ServiceError, 5))
        self.assertEqual(self.call(http_error(400)), (RuntimeError, 1))

    def test_outage_message_and_exit_code(self):
        out = io.StringIO()
        with (
            mock.patch("sys.argv", ["x", "base"]),
            mock.patch.object(nv, "check", side_effect=nv.ServiceError("down")),
            contextlib.redirect_stdout(out),
        ):
            self.assertEqual(nv.main(), 2)
        self.assertIn("not your change", out.getvalue())

    def test_follows_pages(self):
        pages = [
            {"results": [{"vulns": [{"id": "1"}], "next_page_token": "t"}]},
            {"results": [{"vulns": [{"id": "2"}]}]},
        ]
        with mock.patch.object(nv, "osv", side_effect=pages) as osv:
            found = nv.find_vulnerabilities(packages(a="1"))
        self.assertEqual({f.id for f in found}, {"1", "2"})
        self.assertEqual(osv.call_args.args[1]["queries"][0]["page_token"], "t")


class ParseTest(unittest.TestCase):
    def test_npm(self):
        entries = {
            "": {"name": "root"},
            "frontend": {"version": "1.0.0"},
            "node_modules/nexus": {"resolved": "frontend", "link": True},
            "node_modules/@s/a": {"version": "1.0.0"},
            "node_modules/@s/a/node_modules/b": {"version": "2.0.0"},
            "node_modules/alias": {"name": "real", "version": "3.0.0"},
        }
        found = nv.npm_packages(LOCK, json.dumps({"packages": entries}))
        self.assertEqual(
            {(p.name, p.version) for p in found},
            {("@s/a", "1.0.0"), ("b", "2.0.0"), ("real", "3.0.0")},
        )

    def test_python(self):
        text = "-r x.txt\nFlask_Caching==2.4.0\n  # via a==9\nb[c]==1 ; python_version > '3'\nd==2 # e==3\n"
        found = nv.python_packages("requirements.txt", text)
        self.assertEqual(
            {(p.name, p.version) for p in found},
            {("flask-caching", "2.4.0"), ("b", "1"), ("d", "2")},
        )


if __name__ == "__main__":
    unittest.main()
