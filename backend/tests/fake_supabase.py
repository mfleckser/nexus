"""Minimal in-memory stand-in for the supabase-py query builder, covering only
what the services use. Timestamps are stored the way PostgREST returns them
(UTC ISO with +00:00) and compared as instants. The schema it enforces is
`fake_schema.py`, which `test_schema.py` holds to the migrations. Mimicked, with
Postgres's / PostgREST's error codes: unknown columns (PGRST204, 42703), writes
to generated columns (428C9), NOT NULL (23502), CHECK (23514), UNIQUE (23505),
foreign keys (23503) and their on-delete actions, invalid uuid / timestamp text
(22P02 / 22007), defaults, generated columns and BEFORE UPDATE triggers.
`rpc("apply_event_writes")` mirrors the SQL function of that name,
all-or-nothing like a Postgres transaction, incl. its stale-write guard (PT409)."""

import copy
import operator
import re
import uuid
from datetime import UTC, datetime, timedelta

from fake_schema import TABLES, Call
from supabase import PostgrestAPIError


def _pg_error(code, message):
    return PostgrestAPIError({"code": code, "message": message, "details": None, "hint": None})


def _instant(value):
    try:
        dt = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        raise _pg_error("22007", f'invalid input syntax for type timestamp with time zone: "{value}"') from None
    return (dt if dt.tzinfo else dt.replace(tzinfo=UTC)).astimezone(UTC)


def _timestamp(value):
    return _instant(value).isoformat()


def _uuid(value):
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise _pg_error("22P02", f'invalid input syntax for type uuid: "{value}"') from None


# Column type -> how a written value is checked and stored. A new type needs an entry.
STORE = {
    "text": lambda value: value,
    "boolean": lambda value: value,
    "uuid": _uuid,
    "timestamptz": _timestamp,
    "timestamptz[]": lambda values: [_timestamp(v) for v in values],
}


def _cmp(column, value):
    return _instant(value) if column.type == "timestamptz" else value


def _nonblank(text):
    return text is not None and re.search(r"\S", text) is not None


def _holds(check, row, columns):
    """Whether a row passes a CHECK (a tuple, see fake_schema.py). As in SQL, a
    comparison with null passes."""
    kind, col, *rest = check
    value = row[col]
    if kind == "nonblank":
        return value is None or _nonblank(value)
    if kind == "in":
        return value is None or value in rest[0]
    other = row[rest[0]]
    if kind == ">":
        return value is None or other is None or _cmp(columns[col], value) > _cmp(columns[rest[0]], other)
    if kind == "both_or_neither":
        return (value is None) == (other is None)
    if kind == "not_both":
        return value is None or other is None
    raise NotImplementedError(f"check {kind!r}")


def _set_updated_at(new, old, now):
    new["updated_at"] = now


def _set_notes_updated_at(new, old, now):
    if new["notes"] != old["notes"]:
        new["notes_updated_at"] = now


# What fake_schema.py can name as a default / a trigger's function.
DEFAULT_FUNCTIONS = {"now": lambda now: now, "gen_random_uuid": lambda now: str(uuid.uuid4())}
TRIGGER_FUNCTIONS = {"set_updated_at": _set_updated_at, "set_notes_updated_at": _set_notes_updated_at}


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, db, table):
        self.db = db
        self.table = table
        self.schema = TABLES[table]
        self.op = "select"
        self.payload = None
        self.filters = []
        self.negate = False
        self.ordering = []
        self.row_limit = None
        self.columns = None  # None = all

    def select(self, *columns):
        names = [c.strip() for col in columns for c in col.split(",")]
        self.columns = None if names in ([], ["*"]) else names
        for name in self.columns or ():
            self._column(name)
        return self

    def insert(self, row):
        self.op, self.payload = "insert", row
        return self

    def update(self, row):
        self.op, self.payload = "update", row
        return self

    def delete(self):
        self.op = "delete"
        return self

    @property
    def not_(self):
        self.negate = True
        return self

    def _column(self, name):
        if name not in self.schema.columns:
            raise _pg_error("42703", f"column {self.table}.{name} does not exist")
        return self.schema.columns[name]

    def _filter(self, fn):
        negate, self.negate = self.negate, False
        self.filters.append((lambda r: not fn(r)) if negate else fn)
        return self

    def _compare(self, c, v, op):
        column = self._column(c)
        if v is not None:
            v = STORE[column.type](v)  # malformed ids and timestamps are errors
        return self._filter(lambda r: r[c] is not None and op(_cmp(column, r[c]), _cmp(column, v)))

    def eq(self, c, v):
        return self._compare(c, v, operator.eq)

    def lt(self, c, v):
        return self._compare(c, v, operator.lt)

    def gt(self, c, v):
        return self._compare(c, v, operator.gt)

    def gte(self, c, v):
        return self._compare(c, v, operator.ge)

    def is_(self, c, v):
        assert v == "null"
        self._column(c)
        return self._filter(lambda r: r[c] is None)

    def in_(self, c, values):
        store = STORE[self._column(c).type]
        values = [store(v) for v in values]
        return self._filter(lambda r: r[c] in values)

    def or_(self, expr):
        m = re.fullmatch(r'recurrence_end_at\.is\.null,recurrence_end_at\.gt\."(.+)"', expr)
        assert m, expr
        bound = _instant(m.group(1))
        return self._filter(lambda r: r["recurrence_end_at"] is None or _instant(r["recurrence_end_at"]) > bound)

    def order(self, column):
        self._column(column)
        self.ordering.append(column)
        return self

    def limit(self, n):
        self.row_limit = n
        return self

    def _parse(self, payload):
        """The payload as stored values; rejects columns that can't be written."""
        for c in payload:
            if c not in self.schema.columns:
                if self.db.in_rpc:  # plain SQL, no PostgREST schema cache in front
                    raise _pg_error("42703", f'column "{c}" of relation "{self.table}" does not exist')
                raise _pg_error("PGRST204", f"Could not find the '{c}' column of '{self.table}' in the schema cache")
            if self.schema.columns[c].generated:
                raise _pg_error("428C9", f'column "{c}" is a generated column')
        return {c: None if v is None else STORE[self.schema.columns[c].type](v) for c, v in payload.items()}

    def _finish(self, row):
        """Compute a row's generated columns, then check it as it would be written."""
        for c, column in self.schema.columns.items():
            if column.generated:
                kind, source = column.generated
                assert kind == "nonblank", kind
                row[c] = _nonblank(row[source])
        for c, column in self.schema.columns.items():
            if column.not_null and row[c] is None:
                raise _pg_error(
                    "23502", f'null value in column "{c}" of relation "{self.table}" violates not-null constraint'
                )
        for name, check in self.schema.checks.items():
            if not _holds(check, row, self.schema.columns):
                raise _pg_error("23514", f'new row for relation "{self.table}" violates check constraint "{name}"')

    def _default(self, column, now):
        if isinstance(column.default, Call):
            return DEFAULT_FUNCTIONS[column.default.function](now)
        return copy.deepcopy(column.default)

    def _run_triggers(self, new, old, updated, now):
        for _, trigger in sorted(self.schema.triggers.items()):  # Postgres fires them by name
            if not trigger.columns or updated & set(trigger.columns):
                TRIGGER_FUNCTIONS[trigger.function](new, old, now)

    def execute(self):
        if self.db.fail_on == self.op or (self.db.fail_on == "write" and self.op != "select"):
            raise RuntimeError("simulated DB failure")
        rows = self.db.tables[self.table]
        match = [r for r in rows if all(f(r) for f in self.filters)]
        if self.op == "select":
            # Stable sorts applied last-key-first give multi-column ordering; nulls last.
            for col in reversed(self.ordering):
                match.sort(key=lambda r, c=col: (r[c] is None, _cmp(self._column(c), r[c]) if r[c] is not None else 0))
            out = [{c: r[c] for c in self.columns} if self.columns else r for r in match[: self.row_limit]]
            return _Result(copy.deepcopy(out))
        if self.op == "insert":
            values = self._parse(self.payload)
            now = self.db.tick()
            row = {c: self._default(column, now) for c, column in self.schema.columns.items()} | values
            self._finish(row)
            self.db.check_foreign_keys(self.table, [row])
            rows.append(row)
            try:
                self.db.check_unique(self.table)
            except PostgrestAPIError:
                rows.remove(row)  # the statement fails as a whole
                raise
            return _Result([copy.deepcopy(row)])
        if self.op == "update":
            if not self.payload:
                raise RuntimeError("empty update")  # PostgREST rejects these too
            values = self._parse(self.payload)
            now = self.db.tick()
            before = copy.deepcopy(match)
            updated = [{**r, **values} for r in match]
            for new, old in zip(updated, before, strict=True):
                self._run_triggers(new, old, values.keys(), now)
                self._finish(new)
            self.db.check_foreign_keys(self.table, updated)
            for r, new in zip(match, updated, strict=True):
                r.update(new)
            try:
                self.db.check_unique(self.table)
            except PostgrestAPIError:
                for r, old in zip(match, before, strict=True):
                    r.clear()
                    r.update(old)
                raise
            return _Result([copy.deepcopy(r) for r in match])
        self.db.delete_rows(self.table, {r["id"] for r in match})
        return _Result([copy.deepcopy(r) for r in match])


class _Rpc:
    """apply_event_writes: run the ops in order; on any error restore every
    table, as the SQL function's transaction would roll back."""

    def __init__(self, db, ops, result_id):
        self.db = db
        self.ops = copy.deepcopy(ops)
        self.result_id = result_id

    def execute(self):
        db = self.db
        self._check_expected()
        snapshot = copy.deepcopy(db.tables)
        db.in_rpc = True
        try:
            for i, op in enumerate(self.ops):
                if db.fail_after_ops is not None and i >= db.fail_after_ops:
                    raise RuntimeError("simulated DB failure mid-transaction")
                self._apply(op)
            db.in_rpc = False
            db.check_unique("events")
        except Exception:
            for name, rows in snapshot.items():
                db.tables[name][:] = rows
            raise
        finally:
            db.in_rpc = False
        rows = [r for r in db.tables["events"] if r["id"] == self.result_id]
        return _Result(copy.deepcopy(rows))

    def _check_expected(self):
        """Stale-write guard, before any op runs: an update / delete op with
        expect_updated_at fails the call if its row is gone or changed."""
        rows = {r["id"]: r for r in self.db.tables["events"]}
        for op in self.ops:
            expected = op.get("expect_updated_at") if op["op"] in ("update", "delete") else None
            if expected is None or op.get("id") is None:
                continue
            row = rows.get(op["id"])
            if row is None or _instant(row["updated_at"]) != _instant(expected):
                raise _pg_error("PT409", f"event {op['id']} was changed elsewhere")

    def _apply(self, op):
        q = _Query(self.db, "events")
        kind = op["op"]
        if kind == "insert":
            q.insert(op["row"]).execute()
        elif kind == "update":
            if not q.update(op["set"]).eq("id", op["id"]).execute().data:
                raise _pg_error("P0002", f"event {op['id']} not found")
        elif kind == "delete":
            q.delete().eq("id", op["id"]).execute()
        elif kind == "delete_overrides":
            q = q.delete().eq("recurring_event_id", op["master"])
            if op.get("from"):
                q = q.gte("original_start_at", op["from"])
            if op.get("at"):
                q = q.eq("original_start_at", op["at"])
            q.execute()
        elif kind == "relink_tasks":
            if not op.get("from") or not op.get("to"):
                raise _pg_error("22023", "relink_tasks needs from and to")
            _Query(self.db, "tasks").update({"event_id": op["to"]}).eq("event_id", op["from"]).execute()
        else:
            raise _pg_error("22023", f"unknown op {kind!r}")


class FakeSupabase:
    def __init__(self):
        self.tables = {name: [] for name in TABLES}
        self.rows = self.tables["events"]  # the event tests' shorthand
        self.fail_on = None  # set to "update"/"insert"/... to fail that kind of query, "write" for all but selects
        self.fail_after_ops = None  # an rpc fails after applying this many of its ops
        self.in_rpc = False  # unique checks are deferred to the end of an rpc
        self.queries = []  # table names, in call order
        self._clock = datetime(2026, 1, 1, tzinfo=UTC)

    def tick(self) -> str:
        """Strictly increasing timestamps, so created_at ordering is deterministic."""
        self._clock += timedelta(seconds=1)
        return self._clock.isoformat()

    def table(self, name):
        assert name in TABLES, name
        self.queries.append(name)
        return _Query(self, name)

    def check_unique(self, table):
        for name, unique in TABLES[table].unique.items():
            if self.in_rpc and unique.deferrable:
                continue
            seen = set()
            for r in self.tables[table]:
                key = tuple(None if r[c] is None else _cmp(TABLES[table].columns[c], r[c]) for c in unique.columns)
                if None in key:
                    continue  # NULLs are distinct in a unique constraint
                if key in seen:
                    raise _pg_error("23505", f'duplicate key value violates unique constraint "{name}"')
                seen.add(key)

    def rpc(self, name, params):
        assert name == "apply_event_writes", name
        self.queries.append(f"rpc:{name}")
        return _Rpc(self, params["ops"], params.get("result_id"))

    def check_foreign_keys(self, table, rows):
        for name, fk in TABLES[table].foreign_keys.items():
            ids = {r["id"] for r in self.tables[fk.parent]}
            if any(r[fk.column] is not None and r[fk.column] not in ids for r in rows):
                raise _pg_error(
                    "23503", f'insert or update on table "{table}" violates foreign key constraint "{name}"'
                )

    def delete_rows(self, table, ids):
        """Delete rows by id, applying FK on-delete actions."""
        if not ids:
            return
        rows = self.tables[table]
        rows[:] = [r for r in rows if r["id"] not in ids]
        for child, schema in TABLES.items():
            for fk in schema.foreign_keys.values():
                if fk.parent != table:
                    continue
                children = [r for r in self.tables[child] if r[fk.column] in ids]
                if fk.on_delete == "cascade":
                    self.delete_rows(child, {r["id"] for r in children})
                elif fk.on_delete == "set null":
                    now = self.tick()
                    for r in children:
                        old = dict(r)
                        r[fk.column] = None
                        _Query(self, child)._run_triggers(r, old, {fk.column}, now)  # an update like any other
                else:
                    raise NotImplementedError(f"on delete {fk.on_delete}")
