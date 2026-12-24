"""Every tool against the real Flask app on the backend tests' in-memory database, in
process: no network, no live backend. An API change that breaks a tool fails here
(test_server.py's FakeApi wouldn't notice). Needs requirements-dev.txt.

Each tool has a `test_<tool>` that passes every one of its arguments at least once."""

import asyncio
import io
import os
import sys
import unittest
import urllib.error
from collections import defaultdict
from pathlib import Path
from typing import get_args

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools" / "nexus-mcp"))
sys.path.append(str(ROOT / "backend" / "tests"))

from app_case import AppTestCase  # noqa: E402
from mcp.server.mcpserver.exceptions import ToolError  # noqa: E402

import server  # noqa: E402

LA = "America/Los_Angeles"
WINDOW = {"start": "2026-09-28T00:00:00-07:00", "end": "2026-10-20T00:00:00-07:00"}
# Wednesdays 9:00-10:00 PDT.
WEEKLY = {
    "title": "Standup",
    "start_at": "2026-09-30T09:00:00-07:00",
    "end_at": "2026-09-30T10:00:00-07:00",
    "timezone": LA,
    "rrule": "FREQ=WEEKLY;BYDAY=WE",
}


def tool_arguments() -> dict[str, set[str]]:
    """{tool name: its argument names}, from the server itself."""
    tools = asyncio.run(server.build_server(server.NexusApi("http://unused", "")).list_tools())
    return {tool.name: set(tool.input_schema["properties"]) for tool in tools}


class ToolContractTest(AppTestCase):
    def setUp(self):
        super().setUp()
        api = server.NexusApi("http://127.0.0.1:5001", os.environ["NEXUS_API_TOKEN"], opener=self.open)
        self.server = server.build_server(api)
        self.passed = defaultdict(set)  # tool -> arguments passed in calls that succeeded

    def open(self, req, timeout):
        """urlopen, answered by the Flask app."""
        res = self.app.test_client().open(
            req.full_url, method=req.get_method(), data=req.data, headers=dict(req.header_items())
        )
        if res.status_code >= 400:
            raise urllib.error.HTTPError(req.full_url, res.status_code, res.status, {}, io.BytesIO(res.data))
        return io.BytesIO(res.data)

    def call(self, tool, /, **args):
        result = asyncio.run(self.server.call_tool(tool, args))
        self.assertFalse(result.is_error)
        self.passed[tool] |= args.keys()
        data = result.structured_content
        # List returns are wrapped as {"result": [...]}.
        return data["result"] if set(data) == {"result"} else data

    def assert_has(self, row, **fields):
        self.assertEqual({k: row[k] for k in fields}, fields)

    def project(self, title="P"):
        return self.request("POST", "/api/v1/projects", {"title": title, "type": "coding"}, 201)["id"]

    def feature(self, project_id=None, name="F"):
        return self.call("create_feature", project_id=project_id or self.project(), name=name)

    def events(self):
        return self.call("list_events", **WINDOW)

    def test_every_tool_is_covered(self):
        tested = {name.removeprefix("test_") for name in dir(self) if name.startswith("test_")}
        self.assertEqual(tool_arguments().keys() - tested, set(), "add a test_<tool> for these")

    def tearDown(self):
        tool = self._testMethodName.removeprefix("test_")
        expected = tool_arguments().get(tool)
        if expected is not None:
            self.assertIn(tool, self.passed, "the tool was never called successfully")
            self.assertEqual(expected - self.passed[tool], set(), f"{tool} arguments never passed")

    def test_list_projects(self):
        pid = self.project("Nexus")
        [project] = self.call("list_projects")
        self.assert_has(project, id=pid, title="Nexus", description="", type="coding", status="active")

    def test_get_project(self):
        pid = self.project()
        self.request("PUT", f"/api/v1/projects/{pid}", {"notes": "project notes"})
        self.assert_has(self.call("get_project", project_id=pid), id=pid, notes="project notes")

    def test_list_features(self):
        f = self.feature()
        self.feature(self.project("Other"))
        [listed] = self.call("list_features", project_id=f["project_id"])
        self.assert_has(listed, id=f["id"], name="F", has_notes=False, notes_updated_at=None)

    def test_get_feature(self):
        f = self.feature()
        task = self.call("create_task", title="T", feature_id=f["id"])
        self.call("create_task", title="Elsewhere")
        got = self.call("get_feature", feature_id=f["id"])
        self.assert_has(got, id=f["id"], name="F", notes=None)
        self.assertEqual([t["id"] for t in got["tasks"]], [task["id"]])

    def test_create_feature(self):
        pid = self.project()
        self.assert_has(self.feature(pid, "Agent tools"), project_id=pid, name="Agent tools", created_via="agent")

    def test_update_feature(self):
        f = self.feature()
        updated = self.call("update_feature", feature_id=f["id"], name="Renamed", notes="n")
        self.assert_has(updated, name="Renamed", notes="n")

    def test_append_feature_notes(self):
        f = self.feature()
        self.call("append_feature_notes", feature_id=f["id"], text="first")
        ack = self.call("append_feature_notes", feature_id=f["id"], text="second")
        got = self.call("get_feature", feature_id=f["id"])
        self.assertEqual(got["notes"], "first\n\nsecond")
        self.assertIsNotNone(got["notes_updated_at"])
        self.assertEqual(ack, {"id": f["id"], "notes_updated_at": got["notes_updated_at"]})

    def test_list_tasks(self):
        f = self.feature()
        a = self.call("create_task", title="a", feature_id=f["id"])["id"]
        b = self.call("create_task", title="b", project_id=f["project_id"])["id"]
        c = self.call("create_task", title="c")["id"]

        def ids(**filters):
            return [t["id"] for t in self.call("list_tasks", **filters)]

        self.assertEqual(ids(), [a, b, c])
        self.assertEqual(ids(project_id=f["project_id"]), [a, b])
        self.assertEqual(ids(feature_id=f["id"]), [a])
        for status in get_args(server.Status):
            with self.subTest(status=status):
                self.call("update_task", task_id=b, status=status)
                self.assertIn(b, ids(status=[status]))
        self.assertEqual(ids(status=["cancelled", "complete"]), [b])

    def test_get_task(self):
        task = self.call("create_task", title="T")
        self.assertEqual(self.call("get_task", task_id=task["id"]), task)

    def test_create_task(self):
        f = self.feature()
        task = self.call(
            "create_task",
            title="T",
            project_id=f["project_id"],
            feature_id=f["id"],
            description="d",
            due_at="2026-12-01T09:00:00-08:00",
        )
        self.assert_has(
            task,
            title="T",
            project_id=f["project_id"],
            feature_id=f["id"],
            description="d",
            due_at="2026-12-01T17:00:00+00:00",
            status="todo",
            created_via="agent",
        )

    def test_update_task(self):
        f = self.feature()
        tid = self.call("create_task", title="T")["id"]
        ack = self.call(
            "update_task",
            task_id=tid,
            title="U",
            description="d",
            status="active",
            feature_id=f["id"],
            due_at="2026-12-01T17:00:00Z",
        )
        got = self.call("get_task", task_id=tid)
        self.assert_has(
            got,
            title="U",
            description="d",
            status="active",
            feature_id=f["id"],
            project_id=f["project_id"],
            due_at="2026-12-01T17:00:00+00:00",
        )
        self.assertEqual(ack, {"id": tid, "status": "active", "updated_at": got["updated_at"]})
        clearable = get_args(server.ClearableField)
        self.call("update_task", task_id=tid, clear=list(clearable))
        self.assert_has(self.call("get_task", task_id=tid), **dict.fromkeys(clearable))

    def test_list_events(self):
        master = self.call("create_event", **WEEKLY)
        found = self.events()
        self.assertEqual(
            [e["original_start_at"] for e in found],
            [f"2026-{day}T16:00:00+00:00" for day in ("09-30", "10-07", "10-14")],
        )
        for e in found:
            self.assert_has(e, recurring_event_id=master["id"], rrule=WEEKLY["rrule"])
            self.assertRegex(e["id"], server.OCCURRENCE_ID)  # how update_event spots an occurrence id

    def test_create_event(self):
        event = self.call(
            "create_event",
            title="Trip",
            start_at="2026-10-02T00:00:00-07:00",
            end_at="2026-10-04T00:00:00-07:00",
            all_day=True,
            description="d",
            category="travel",
            timezone=LA,
            rrule="FREQ=YEARLY",
        )
        self.assert_has(
            event,
            title="Trip",
            start_at="2026-10-02T07:00:00+00:00",
            end_at="2026-10-04T07:00:00+00:00",
            all_day=True,
            description="d",
            category="travel",
            timezone=LA,
            rrule="FREQ=YEARLY",
            created_via="agent",
        )

    def test_update_event(self):
        self.update_plain_event()
        self.update_occurrences()

    def update_plain_event(self):
        plain = self.call("create_event", title="Call", start_at=WEEKLY["start_at"], end_at=WEEKLY["end_at"])["id"]
        ack = self.call(
            "update_event",
            event_id=plain,
            title="Trip",
            description="d",
            category="travel",
            start_at="2026-10-02T00:00:00-07:00",
            end_at="2026-10-03T00:00:00-07:00",
            all_day=True,
            timezone=LA,
        )
        [event] = self.events()
        self.assert_has(
            event,
            id=plain,
            title="Trip",
            description="d",
            category="travel",
            start_at="2026-10-02T07:00:00+00:00",
            end_at="2026-10-03T07:00:00+00:00",
            all_day=True,
            timezone=LA,
        )
        self.assertEqual(ack, {"id": plain, "updated_at": event["updated_at"]})
        clearable = get_args(server.ClearableEventField)
        self.call("update_event", event_id=plain, clear=list(clearable))
        self.assert_has(self.events()[0], **dict.fromkeys(clearable))
        self.call("update_event", event_id=plain, rrule="FREQ=DAILY;COUNT=2")
        self.assertEqual(len(self.events()), 2)
        self.request("DELETE", f"/api/v1/events/{plain}")

    def update_occurrences(self):
        titles = {
            "this": ["Standup", "X", "Standup"],
            "following": ["Standup", "X", "X"],
            "all": ["X", "X", "X"],
        }
        self.assertEqual(titles.keys(), set(get_args(server.Scope)))
        for scope, expected in titles.items():
            with self.subTest(scope=scope):
                master = self.call("create_event", **WEEKLY)["id"]
                second = self.events()[1]
                self.call(
                    "update_event",
                    recurring_event_id=second["recurring_event_id"],
                    original_start_at=second["original_start_at"],
                    scope=scope,
                    title="X",
                )
                found = self.events()
                self.assertEqual([e["title"] for e in found], expected)
                for event_id in {master, *(e["recurring_event_id"] for e in found)}:
                    self.request("DELETE", f"/api/v1/events/{event_id}")

    def test_api_errors_reach_the_agent(self):
        with self.assertRaisesRegex(ToolError, "Nexus API 404: task .* not found"):
            self.call("get_task", task_id="00000000-0000-0000-0000-000000000000")
        with self.assertRaisesRegex(ToolError, "Nexus API 400: an all-day event must start and end at midnight"):
            self.call("create_event", **{**WEEKLY, "all_day": True})


if __name__ == "__main__":
    unittest.main()
