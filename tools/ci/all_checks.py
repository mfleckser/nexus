"""The summary job of .github/workflows/ci.yml: fails unless every other job in the file is
in its `needs` and succeeded, so a new job can't be left out of "All checks".

Run by that job, with NEEDS set to the workflow's `toJSON(needs)`."""

import json
import os
import re
import sys
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml"


def job_ids(workflow: str) -> set[str]:
    """The keys right under `jobs:`. No YAML parser: the runner's Python may not have one."""
    ids, in_jobs, indent = set(), False, None
    for line in workflow.splitlines():
        key = re.match(r"( *)[\"']?([\w-]+)[\"']?\s*:", line)
        if not key:
            continue
        if not key[1]:
            in_jobs = key[2] == "jobs"
        elif in_jobs:
            indent = indent or key[1]  # the first job's
            if key[1] == indent:
                ids.add(key[2])
    return ids


def problems(workflow: str, needs: dict, summary_job: str) -> list[str]:
    missing = job_ids(workflow) - {summary_job} - needs.keys()
    return [
        f"{job} isn't in the `needs` of {summary_job}" for job in sorted(missing)
    ] + [
        f"{job}: {need['result']}"
        for job, need in needs.items()
        if need["result"] != "success"
    ]


def main() -> int:
    needs = json.loads(os.environ["NEEDS"])
    found = problems(WORKFLOW.read_text(), needs, os.environ["GITHUB_JOB"])
    for problem in found:
        print(f"::error::{problem}")
    if not found:
        print("Succeeded:", ", ".join(needs))
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
