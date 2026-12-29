"""The fake database matches the migrations, and rejects what the real one would."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from fake_schema import FUNCTIONS, TABLES, Call, Column, ForeignKey, Trigger, Unique
from fake_supabase import DEFAULT_FUNCTIONS, STORE, TRIGGER_FUNCTIONS, FakeSupabase
from migration_schema import MIGRATIONS, MigrationError, build, differences
from supabase import PostgrestAPIError

NO_ID = "00000000-0000-0000-0000-000000000000"


class MigrationsTest(unittest.TestCase):
    """The real migration files against fake_schema.py."""

    @classmethod
    def setUpClass(cls):
        cls.tables, cls.functions = build(MIGRATIONS.glob("*.sql"))

    def test_fake_matches_migrations(self):
        diff = differences(self.tables, TABLES)
        self.assertFalse(diff, "\ntests/fake_schema.py and the migrations disagree:\n  " + "\n  ".join(diff))

    def test_fake_mirrors_the_latest_functions(self):
        for name in sorted({*self.functions, *FUNCTIONS}):
            with self.subTest(function=name):
                self.assertEqual(
                    self.functions.get(name),
                    FUNCTIONS.get(name),
                    f"{name}() changed: bring its mirror in fake_supabase.py in line, then update FUNCTIONS",
                )

    def test_fake_implements_its_schema(self):
        columns = [c for t in TABLES.values() for c in t.columns.values()]
        self.assertLessEqual({c.type for c in columns}, STORE.keys())
        self.assertLessEqual({c.default.function for c in columns if isinstance(c.default, Call)}, {*DEFAULT_FUNCTIONS})
        self.assertLessEqual(
            {t.function for table in TABLES.values() for t in table.triggers.values()}, {*TRIGGER_FUNCTIONS}
        )
        self.assertLessEqual(
            {fk.on_delete for t in TABLES.values() for fk in t.foreign_keys.values()}, {"cascade", "set null"}
        )


class BuilderTest(unittest.TestCase):
    """migration_schema.py on small migrations."""

    BASE = "create table a (id uuid primary key default gen_random_uuid(), name text not null, n text);"

    def build(self, *sqls, names=None):
        with TemporaryDirectory() as folder:
            names = names or [f"2026010100000{i}_m.sql" for i in range(len(sqls))]
            for name, sql in zip(names, sqls, strict=True):
                Path(folder, name).write_text(sql)
            return build(Path(folder).glob("*.sql"))

    def test_builds_tables_in_order(self):
        tables, functions = self.build(
            self.BASE,
            """
            create table b (
                id uuid primary key,
                a_id uuid references a on delete cascade,
                at timestamptz default now(),
                kind text default 'x' check (kind in ('x', 'y')),
                unique (a_id, at)
            );
            create function touch() returns trigger language plpgsql as $$ begin return new; end; $$;
            create trigger a_touch before update of n on a for each row execute function touch();
            """,
            """
            alter table a add constraint a_pair check ((x is null) = (y is null)),
                add x text, add y boolean default true, alter column name drop not null;
            alter table b drop constraint b_kind_check, alter column kind drop default;
            """,
        )
        self.assertEqual(
            tables["a"].columns,
            {
                "id": Column("uuid", not_null=True, default=Call("gen_random_uuid")),
                "name": Column("text"),
                "n": Column("text"),
                "x": Column("text"),
                "y": Column("boolean", default=True),
            },
        )
        self.assertEqual(tables["a"].checks, {"a_pair": ("both_or_neither", "x", "y")})
        self.assertEqual(tables["a"].triggers, {"a_touch": Trigger("touch", ("n",))})
        self.assertEqual(tables["b"].columns["kind"], Column("text"))
        self.assertEqual(tables["b"].checks, {})
        self.assertEqual(tables["b"].foreign_keys, {"b_a_id_fkey": ForeignKey("a_id", "a", "cascade")})
        self.assertEqual(tables["b"].unique, {"b_a_id_at_key": Unique(("a_id", "at"))})
        self.assertEqual(functions, {"touch": "20260101000001_m.sql"})

    def test_drop_column_takes_its_constraints(self):
        tables, _ = self.build(
            self.BASE + "alter table a add constraint c check (n in ('x')), add constraint d check (name ~ '\\S');"
            "alter table a drop column n;"
        )
        self.assertEqual((list(tables["a"].columns), list(tables["a"].checks)), (["id", "name"], ["d"]))

    def test_broken_migrations_are_named(self):
        for sql, message in {
            "alter tabel a add x text;": r"m\.sql:2: syntax error at or near \"tabel\"",
            "alter table a add x txet;\nalter table a add x text;": r'm\.sql:3: AlterTableStmt: "x" already exists',
            "alter table nope add x text;": 'table "nope" does not exist',
            "create index on a (nope);": 'column "nope" of "a" does not exist',
            "create index on a (n) where nope is null;": 'column "nope" does not exist',
            "update a set nope = 'x';": 'column "nope" of "a" does not exist',
            "update a set n = 'x' where nope is null;": 'column "nope" does not exist',
            "alter table a add constraint c check (nope ~ '\\S');": 'column "nope" of "a" does not exist',
            "alter table a add b_id uuid references b(id);": 'table "b" does not exist',
            "alter table a alter column nope set not null;": 'column "nope" of "a" does not exist',
            "alter table a drop constraint nope;": 'constraint "nope" of "a" does not exist',
            "create index i on a (n);\ncreate index i on a (name);": r'm\.sql:3: IndexStmt: index "i" already exists',
            "alter table a add a_id text references a;": 'column "a_id" and "a.id" have different types',
            "create function f() returns int language plpgsql as $$ begin retrun 1; end; $$;": "syntax error",
            "create function f() returns int language sql as $$ slect 1 $$;": "syntax error",
        }.items():
            with self.subTest(sql=sql), self.assertRaisesRegex(MigrationError, message):
                self.build(self.BASE + "\n" + sql)

    def test_unknown_sql_fails_instead_of_being_skipped(self):
        for sql in (
            "drop table a;",
            "do $$ begin end $$;",
            "create view v as select * from a;",
            "alter table a rename column n to m;",
            "alter table a alter column n type uuid using n::uuid;",
            "alter table a add x varchar(5);",
            "alter table a add x text default lower('X');",
            'alter table a add x text collate "C";',
            "alter table a add x int generated always as identity;",
            "alter table a add x text generated always as (upper(n)) stored;",
            "alter table a add constraint c check (length(n) > 3);",
            "alter table a add constraint c check (n not in ('x'));",
            "alter table a add constraint c check (n !~ '\\S');",
            "alter table a add constraint c exclude using gist (n with =);",
            "alter table a add a_id uuid references a(id) on update cascade;",
            "alter table a add a_id uuid references a(id) deferrable;",
            "alter table a drop column n cascade;",
            "create unique index on a (n);",
            "create index on a (n) include (name);",
            "alter table a add x boolean default now();",
            "alter table a add x timestamptz, add constraint c check (x > n);",
            "create function f(x int) returns int language sql as 'select 1';"
            "create or replace function f(x text) returns int language sql as 'select 1';",
            "create function f() returns int language sql as 'select 1'; alter function f() strict;",
            "create function f() returns int language sql as 'select 1';"
            "revoke execute on function f() from service_role;",
            "create table other.t (id uuid);",
            "create function f() returns trigger language plpgsql as $$ begin return new; end; $$;"
            "create trigger t after insert on a for each row execute function f();",
        ):
            with (
                self.subTest(sql=sql),
                self.assertRaisesRegex(MigrationError, "not supported|unsupported|other than"),
            ):
                self.build(self.BASE + sql)

    def test_misnamed_files_fail(self):
        for names in (["add_x.sql"], ["20260101_m.sql"], ["20260101000000_a.sql", "20260101000000_b.sql"]):
            with self.subTest(names=names), self.assertRaisesRegex(MigrationError, "Supabase CLI"):
                self.build(*["" for _ in names], names=names)

    def test_differences_name_table_and_column(self):
        def diff(sql):
            return differences(self.build(self.BASE + sql)[0], self.build(self.BASE)[0])

        for sql, expected in {
            "alter table a add x text;": "column a.x: in the migrations, but missing from the fake",
            "alter table a drop column n;": "column a.n: in the fake, but no migration creates it",
            "alter table a alter column n set not null;": "column a.n: the migrations say",
            "alter table a alter column n set default 'x';": "column a.n: the migrations say",
            "alter table a add constraint c check (n in ('x'));": "check on a, c: in the migrations",
            "alter table a add constraint c foreign key (id) references a on delete cascade;": "foreign key on a, c: ",
            "alter table a add constraint c unique (n);": "unique constraint on a, c: in the migrations",
            "alter table a enable row level security;": "row level security on a: on in the migrations only",
            "create table b (id uuid primary key);": "table b: in the migrations, but missing from the fake",
        }.items():
            with self.subTest(sql=sql):
                (line,) = diff(sql)
                self.assertIn(expected, line)
        self.assertEqual(diff(""), [])


class FakeRejectsTest(unittest.TestCase):
    """The fake answers bad writes with the code PostgREST would."""

    EVENT = {"title": "E", "start_at": "2026-10-01T16:00:00Z", "end_at": "2026-10-01T17:00:00Z"}

    def setUp(self):
        self.db = FakeSupabase()

    def insert(self, table, **row):
        return self.db.table(table).insert(row).execute().data[0]

    def assertCode(self, code, query):
        with self.assertRaises(PostgrestAPIError) as caught:
            query()
        self.assertEqual(caught.exception.code, code, caught.exception.message)

    def test_unknown_columns(self):
        t = self.insert("tasks", title="T")
        tasks = lambda: self.db.table("tasks")  # noqa: E731
        self.assertCode("PGRST204", lambda: tasks().insert({"title": "T", "priority": 1}).execute())
        self.assertCode("PGRST204", lambda: tasks().update({"priority": 1}).eq("id", t["id"]).execute())
        self.assertCode("PGRST204", lambda: tasks().update({"priority": 1}).eq("id", NO_ID).execute())  # no such row
        self.assertCode("42703", lambda: tasks().select("id,priority").execute())
        self.assertCode("42703", lambda: tasks().select("*").eq("priority", 1).execute())
        self.assertCode("42703", lambda: tasks().select("*").order("priority").execute())
        self.assertEqual(self.db.tables["tasks"], [t])

    def test_unknown_columns_in_the_rpc(self):
        ev = self.insert("events", **self.EVENT)
        for op in (
            {"op": "insert", "row": {**self.EVENT, "colour": "red"}},
            {"op": "update", "id": ev["id"], "set": {"colour": "red"}},
        ):
            with self.subTest(op=op["op"]):
                self.assertCode("42703", lambda op=op: self.db.rpc("apply_event_writes", {"ops": [op]}).execute())

    def test_ids_match_in_any_spelling(self):
        p = self.insert("projects", id="ABCDEFAB-0000-0000-0000-000000000000", title="P", description="")
        self.assertEqual(self.insert("tasks", title="T", project_id=p["id"].upper())["project_id"], p["id"])
        found = self.db.table("projects").select("id").eq("id", p["id"].upper()).execute().data
        self.assertEqual(found, [{"id": p["id"]}])

    def test_generated_columns_cannot_be_written(self):
        p = self.insert("projects", title="P", description="")
        self.assertCode("428C9", lambda: self.insert("features", project_id=p["id"], name="F", has_notes=True))

    def test_every_foreign_key(self):
        p = self.insert("projects", title="P", description="")
        f = self.insert("features", project_id=p["id"], name="F")
        ev = self.insert("events", **self.EVENT)
        t = self.insert("tasks", title="T", project_id=p["id"], feature_id=f["id"], event_id=ev["id"])
        slot = {**self.EVENT, "original_start_at": self.EVENT["start_at"]}
        override = self.insert("events", **slot, recurring_event_id=ev["id"])
        rows = {
            ("tasks", "project_id"): (t, {"title": "T"}),
            ("tasks", "feature_id"): (t, {"title": "T"}),
            ("tasks", "event_id"): (t, {"title": "T"}),
            ("features", "project_id"): (f, {"name": "F"}),
            ("events", "recurring_event_id"): (override, slot),
        }
        keys = {(name, fk.column) for name, table in TABLES.items() for fk in table.foreign_keys.values()}
        self.assertEqual(rows.keys(), keys)
        for (table, col), (row, new) in rows.items():
            with self.subTest(table=table, column=col):
                self.assertCode("23503", lambda t=table, n=new, c=col: self.insert(t, **n, **{c: NO_ID}))
                update = self.db.table(table).update({col: NO_ID}).eq("id", row["id"])
                self.assertCode("23503", update.execute)

    def test_checks(self):
        self.assertCode("23514", lambda: self.insert("tasks", title=" \n"))
        self.assertCode("23514", lambda: self.insert("tasks", title="T", status="done"))
        self.assertCode("23514", lambda: self.insert("events", **{**self.EVENT, "end_at": self.EVENT["start_at"]}))
        master = self.insert("events", **self.EVENT, rrule="FREQ=DAILY")
        self.assertCode("23514", lambda: self.insert("events", **self.EVENT, recurring_event_id=master["id"]))
        both = {"recurring_event_id": master["id"], "original_start_at": self.EVENT["start_at"], "rrule": "FREQ=DAILY"}
        self.assertCode("23514", lambda: self.insert("events", **self.EVENT, **both))
        self.assertCode("23502", lambda: self.insert("tasks", title="T", status=None))

    def test_notes_trigger(self):
        p = self.insert("projects", title="P", description="")

        def update(**row):
            return self.db.table("projects").update(row).eq("id", p["id"]).execute().data[0]

        self.assertIsNone(update(title="Q")["notes_updated_at"])
        edited = update(notes="x")
        self.assertEqual(edited["notes_updated_at"], edited["updated_at"])
        self.assertEqual(update(notes="x")["notes_updated_at"], edited["notes_updated_at"])  # unchanged text

    def test_a_delete_that_clears_a_link_fires_update_triggers(self):
        ev = self.insert("events", **self.EVENT)
        linked, other = self.insert("tasks", title="T", event_id=ev["id"]), self.insert("tasks", title="U")
        self.db.table("events").delete().eq("id", ev["id"]).execute()
        cleared, untouched = self.db.tables["tasks"]
        self.assertEqual({**cleared, "updated_at": None}, {**linked, "event_id": None, "updated_at": None})
        self.assertGreater(cleared["updated_at"], linked["updated_at"])
        self.assertEqual(untouched, other)


if __name__ == "__main__":
    unittest.main()
