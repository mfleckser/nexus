"""Shared base for the event tests: request helpers over the fake's rows."""

from datetime import UTC, datetime
from unittest import mock

from app_case import AppTestCase

from app.services import event_service as es

LA = "America/Los_Angeles"
# weekly_wed's Oct 14 occurrence, an hour later.
AN_HOUR_LATER = {"start_at": "2026-10-14T17:00:00Z", "end_at": "2026-10-14T18:00:00Z"}


def frozen_now(*args):
    """Freeze the service's "now" (the split rule depends on it)."""
    return mock.patch.object(es, "_now", return_value=datetime(*args, tzinfo=UTC))


class EventTestCase(AppTestCase):
    DEFAULTS = {"title": "Standup"}  # create()'s body defaults
    WINDOW = ("2026-09-28T00:00:00Z", "2026-10-31T00:00:00Z")  # events()' default window

    def create(self, status=201, **body):
        return self.request("POST", "/api/v1/events", {**self.DEFAULTS, **body}, status)

    def weekly_wed(self, rrule="FREQ=WEEKLY;BYDAY=WE", **kw):
        """Wednesdays 9:00-10:00 PDT from Wed 2026-09-30."""
        return self.create(
            start_at="2026-09-30T16:00:00Z", end_at="2026-09-30T17:00:00Z", timezone=LA, rrule=rrule, **kw
        )

    def events(self, start=None, end=None):
        return self.request("GET", f"/api/v1/events?start={start or self.WINDOW[0]}&end={end or self.WINDOW[1]}")

    def put_occ(self, master_id, original_start, body, status=200):
        return self.request("PUT", f"/api/v1/events/{master_id}/occurrences/{original_start}", body, status)

    def delete_occ(self, master_id, original_start, scope="this", status=200):
        path = f"/api/v1/events/{master_id}/occurrences/{original_start}?scope={scope}"
        return self.request("DELETE", path, status=status)

    def put_occ_ops(self, master_id, original_start, body):
        """put_occ, plus the ops of the one RPC it sends (spied, still applied)."""
        with mock.patch.object(es, "_apply", wraps=es._apply) as spy:
            res = self.put_occ(master_id, original_start, body)
        spy.assert_called_once()  # one RPC, one transaction
        return res, spy.call_args.args[0]

    def row(self, event_id):
        return next((r for r in self.db.rows if r["id"] == event_id), None)

    def task_on(self, event_id, title="T"):
        return self.request("POST", "/api/v1/tasks", {"title": title, "event_id": event_id}, status=201)["id"]

    def link(self, task_id):
        return self.request("GET", f"/api/v1/tasks/{task_id}")["event_id"]
