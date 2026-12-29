"""Fail if this checkout has a high or critical vulnerability that a base commit doesn't.

    python3 tools/ci/new_vulnerabilities.py <base commit>

Reads every committed package-lock.json and requirements*.txt at the base and at HEAD and
looks the pinned versions up in OSV (https://osv.dev, which includes GitHub's advisories).
Vulnerabilities the base already has are only listed. Exit codes: 1 new vulnerabilities,
2 OSV couldn't be reached (nothing to do with the change).
"""

import contextlib
import http.client
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from fnmatch import fnmatch
from pathlib import PurePosixPath
from typing import NamedTuple

OSV = "https://api.osv.dev/v1"
BATCH = 500  # OSV takes at most 1000 queries at once
RETRY_DELAYS = (2, 5, 15, 30)  # seconds
SEVERITIES = ("LOW", "MODERATE", "UNKNOWN", "HIGH", "CRITICAL")
FAILING = ("UNKNOWN", "HIGH", "CRITICAL")


class ServiceError(Exception):
    """OSV is unreachable or answers with something unusable."""


class NotFound(ServiceError):
    """OSV has no such entry."""


class Package(NamedTuple):
    file: str
    ecosystem: str
    name: str
    version: str


class Finding(NamedTuple):
    package: Package
    id: str


# --- What's installed ---


def npm_packages(file: str, text: str) -> set[Package]:
    found = set()
    for path, entry in json.loads(text)["packages"].items():
        # Entries outside node_modules are this repo's own workspaces; links point at them.
        if "node_modules/" in path and not entry.get("link"):
            name = entry.get("name") or path.rpartition("node_modules/")[2]
            found.add(Package(file, "npm", name, entry["version"]))
    return found


def python_packages(file: str, text: str) -> set[Package]:
    pins = re.findall(
        r"^\s*([A-Za-z0-9._-]+)\s*(?:\[[^\]]*\])?\s*==\s*([^\s;#]+)", text, re.MULTILINE
    )
    return {
        Package(file, "PyPI", re.sub(r"[-_.]+", "-", name).lower(), version)
        for name, version in pins
    }


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], text=True)


def packages_at(commit: str) -> set[Package]:
    found = set()
    for file in git("ls-tree", "-rz", "--name-only", commit).split("\0"):
        name = PurePosixPath(file).name
        if name == "package-lock.json":
            found |= npm_packages(file, git("show", f"{commit}:{file}"))
        elif fnmatch(name, "requirements*.txt"):
            found |= python_packages(file, git("show", f"{commit}:{file}"))
    return found


# --- What's known about it ---


def osv(path: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode()
    for delay in (*RETRY_DELAYS, None):
        try:
            with urllib.request.urlopen(f"{OSV}{path}", data, timeout=30) as response:
                return json.load(response)
        except (OSError, http.client.HTTPException, ValueError) as e:
            status = e.code if isinstance(e, urllib.error.HTTPError) else None
            if status == 404:
                raise NotFound(f"{OSV}{path}: {e}") from e
            if status and 400 <= status < 500 and status not in (408, 429):
                raise RuntimeError(f"OSV refused the query to {path}: {e}") from e
            if delay is None:
                raise ServiceError(f"{OSV}{path}: {e}") from e
            print(f"OSV: {e}; trying again in {delay}s", flush=True)
            time.sleep(delay)
    raise AssertionError("unreachable")


def find_vulnerabilities(packages: set[Package]) -> set[Finding]:
    found = set()
    queries = [
        (
            package,
            {
                "package": {"name": package.name, "ecosystem": package.ecosystem},
                "version": package.version,
            },
        )
        for package in sorted(packages)
    ]
    while queries:
        batch, queries = queries[:BATCH], queries[BATCH:]
        results = osv("/querybatch", {"queries": [query for _, query in batch]})
        results = results.get("results", [])
        if len(results) != len(batch):
            raise ServiceError(f"{len(results)} answers to {len(batch)} queries")
        for (package, query), result in zip(batch, results, strict=True):
            found |= {Finding(package, v["id"]) for v in result.get("vulns", [])}
            if token := result.get("next_page_token"):
                queries.append((package, {**query, "page_token": token}))
    return found


def severity(vuln: dict) -> str:
    """GitHub's rating. Malware counts as critical; no rating at all counts as failing."""
    if vuln["id"].startswith("MAL-"):
        return "CRITICAL"
    rated = [vuln]
    if not vuln["id"].startswith("GHSA-"):
        for alias in vuln.get("aliases", []):
            if alias.startswith("GHSA-"):
                with contextlib.suppress(NotFound):  # OSV may not have it yet
                    rated.append(osv(f"/vulns/{alias}"))
    ratings = [str(v.get("database_specific", {}).get("severity")) for v in rated]
    known = [rating for rating in ratings if rating in SEVERITIES]
    return max(known, key=SEVERITIES.index, default="UNKNOWN")


# --- The verdict ---


def is_new(finding: Finding, base: set[Finding]) -> bool:
    """Whether the base has that vulnerability in that package (at any version) already, so
    a bump that doesn't fix an old one isn't blamed for it."""
    package = finding.package
    return not any(
        (b.package.file, b.package.name, b.id)
        == (package.file, package.name, finding.id)
        for b in base
    )


def describe(finding: Finding, rating: str, vulns: dict[str, dict]) -> str:
    summary = " ".join(vulns[finding.id].get("summary", "").split())
    package = finding.package
    return (
        f"- {rating} {package.name} {package.version} ({package.file}): {summary} "
        f"https://osv.dev/vulnerability/{finding.id}"
    )


def annotate(kind: str, title: str, message: str) -> None:
    """Shows on the GitHub run's summary page."""
    message = message.replace("%", "%25").replace("\n", "%0A")
    print(f"::{kind} title={title}::{message}", flush=True)


def check(base_commit: str) -> int:
    base_packages, head_packages = packages_at(base_commit), packages_at("HEAD")
    if not head_packages:
        sys.exit("No lockfiles found at HEAD")
    findings = find_vulnerabilities(base_packages | head_packages)
    base = {f for f in findings if f.package in base_packages}
    head = sorted(f for f in findings if f.package in head_packages)

    ids = sorted({f.id for f in head})
    with ThreadPoolExecutor(8) as pool:
        vulns = dict(zip(ids, pool.map(lambda i: osv(f"/vulns/{i}"), ids), strict=True))
        ratings = dict(zip(ids, pool.map(severity, vulns.values()), strict=True))

    old = [f for f in head if not is_new(f, base)]
    new = [f for f in head if is_new(f, base)]
    failing = [f for f in new if ratings[f.id] in FAILING]
    minor = [f for f in new if ratings[f.id] not in FAILING]

    print(f"{len(head_packages)} pinned packages checked against {base_commit}")
    for title, group in (("Already in the base", old), ("New, below high", minor)):
        if group:
            print(f"\n{title}:")
            print("\n".join(describe(f, ratings[f.id], vulns) for f in group))
            worst: dict[str, str] = {}
            for f in group:
                name = f"{f.package.name} {f.package.version}"
                rating = worst.get(name, "LOW")
                worst[name] = max(rating, ratings[f.id], key=SEVERITIES.index)
            names = ", ".join(f"{name} ({worst[name].lower()})" for name in worst)
            annotate("notice", f"{title} (not failing)", names)
    if failing:
        lines = "\n".join(describe(f, ratings[f.id], vulns) for f in failing)
        print(f"\nNew, high or critical:\n{lines}")
        annotate("error", "This change adds vulnerable dependencies", lines)
        return 1
    print("\nNo new high or critical vulnerabilities")
    return 0


def main() -> int:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    try:
        return check(sys.argv[1])
    except ServiceError as e:
        annotate(
            "error",
            "Vulnerability service unavailable",
            f"This is OSV (osv.dev), not your change: re-run the job later. {e}",
        )
        return 2


if __name__ == "__main__":
    sys.exit(main())
