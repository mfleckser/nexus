"""The database schema as FakeSupabase enforces it, written out by hand.
`test_schema.py` builds the same structure from the migration files and fails on
any difference, so a schema change needs both the migration and an edit here.

A CHECK or generated-column expression is a tuple the fake can evaluate
(`migration_schema.py` translates the SQL into the same tuples):
  ("nonblank", col)          col ~ '\\S'
  ("in", col, {values})      col in (values)
  (">", a, b)                a > b
  ("both_or_neither", a, b)  (a is null) = (b is null)
  ("not_both", a, b)         not (a is not null and b is not null)
"""

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Call:
    """A default computed per row, e.g. now()."""

    function: str


@dataclass(frozen=True)
class Column:
    type: str
    not_null: bool = False
    default: object = None  # a literal or a Call; None = null
    generated: tuple | None = None  # for "nonblank", null counts as false


@dataclass(frozen=True)
class ForeignKey:
    """References the parent's id."""

    column: str
    parent: str
    on_delete: str


@dataclass(frozen=True)
class Unique:
    columns: tuple
    deferrable: bool = False


@dataclass(frozen=True)
class Trigger:
    """BEFORE UPDATE, per row; `columns` limits it to updates that set one of them."""

    function: str
    columns: tuple = ()


@dataclass
class Table:
    columns: dict[str, Column]
    checks: dict[str, tuple] = field(default_factory=dict)
    unique: dict[str, Unique] = field(default_factory=dict)
    foreign_keys: dict[str, ForeignKey] = field(default_factory=dict)
    triggers: dict[str, Trigger] = field(default_factory=dict)
    primary_key: tuple = ("id",)
    row_security: bool = True  # required of every table: it keeps the publishable key out


# On every table.
BASE_COLUMNS = {
    "id": Column("uuid", not_null=True, default=Call("gen_random_uuid")),
    "created_at": Column("timestamptz", not_null=True, default=Call("now")),
    "updated_at": Column("timestamptz", not_null=True, default=Call("now")),
}
CREATED_VIA = ("in", "created_via", frozenset({"desktop", "mobile", "agent"}))

TABLES = {
    "tasks": Table(
        columns={
            **BASE_COLUMNS,
            "title": Column("text", not_null=True),
            "description": Column("text"),
            "status": Column("text", not_null=True, default="todo"),
            "due_at": Column("timestamptz"),
            "completed_at": Column("timestamptz"),
            "project_id": Column("uuid"),
            "feature_id": Column("uuid"),
            "event_id": Column("uuid"),
            "created_via": Column("text"),
        },
        checks={
            "tasks_title_check": ("nonblank", "title"),
            "status_check": ("in", "status", frozenset({"todo", "active", "blocked", "complete", "cancelled"})),
            "tasks_created_via_check": CREATED_VIA,
        },
        foreign_keys={
            "tasks_event_id_fkey": ForeignKey("event_id", "events", "set null"),
            "tasks_project_id_fkey": ForeignKey("project_id", "projects", "set null"),
            "tasks_feature_id_fkey": ForeignKey("feature_id", "features", "set null"),
        },
        triggers={"tasks_updated_at": Trigger("set_updated_at")},
    ),
    "events": Table(
        columns={
            **BASE_COLUMNS,
            "title": Column("text", not_null=True),
            "description": Column("text"),
            "category": Column("text"),
            "start_at": Column("timestamptz", not_null=True),
            "end_at": Column("timestamptz", not_null=True),
            "all_day": Column("boolean"),
            "timezone": Column("text", not_null=True, default="UTC"),
            "rrule": Column("text"),
            "recurrence_end_at": Column("timestamptz"),
            "exdates": Column("timestamptz[]", not_null=True, default=[]),
            "recurring_event_id": Column("uuid"),
            "original_start_at": Column("timestamptz"),
            "created_via": Column("text"),
        },
        checks={
            "events_title_check": ("nonblank", "title"),
            "events_end_after_start_check": (">", "end_at", "start_at"),
            "events_override_pair_check": ("both_or_neither", "recurring_event_id", "original_start_at"),
            "events_master_not_override_check": ("not_both", "rrule", "recurring_event_id"),
            "events_created_via_check": CREATED_VIA,
        },
        unique={"events_override_unique": Unique(("recurring_event_id", "original_start_at"), deferrable=True)},
        foreign_keys={"events_recurring_event_id_fkey": ForeignKey("recurring_event_id", "events", "cascade")},
        triggers={"events_updated_at": Trigger("set_updated_at")},
    ),
    "projects": Table(
        columns={
            **BASE_COLUMNS,
            "title": Column("text", not_null=True),
            "description": Column("text", not_null=True),
            "type": Column("text"),
            "status": Column("text", default="active"),
            "notes": Column("text"),
            "notes_updated_at": Column("timestamptz"),
            "show_tasks_in_main_view": Column("boolean", not_null=True, default=True),
            "created_via": Column("text"),
        },
        checks={
            "projects_title_check": ("nonblank", "title"),
            "projects_type_check": ("in", "type", frozenset({"coding", "learning", "fitness", "other"})),
            "projects_status_check": (
                "in", "status", frozenset({"planning", "active", "paused", "complete", "archived"}),
            ),
            "projects_created_via_check": CREATED_VIA,
        },
        triggers={
            "projects_updated_at": Trigger("set_updated_at"),
            "projects_notes_updated_at": Trigger("set_notes_updated_at", ("notes",)),
        },
    ),
    "features": Table(
        columns={
            **BASE_COLUMNS,
            "project_id": Column("uuid", not_null=True),
            "name": Column("text", not_null=True),
            "notes": Column("text"),
            "notes_updated_at": Column("timestamptz"),
            "has_notes": Column("boolean", generated=("nonblank", "notes")),
            "created_via": Column("text"),
        },
        checks={
            "features_name_check": ("nonblank", "name"),
            "features_created_via_check": CREATED_VIA,
        },
        foreign_keys={"features_project_id_fkey": ForeignKey("project_id", "projects", "cascade")},
        triggers={
            "features_updated_at": Trigger("set_updated_at"),
            "features_notes_updated_at": Trigger("set_notes_updated_at", ("notes",)),
        },
    ),
}  # fmt: skip

# The SQL functions fake_supabase.py mirrors, and the migration whose version it
# mirrors. A migration that redefines one fails test_schema.py until the mirror
# has been brought in line and the name here updated.
FUNCTIONS = {
    "set_updated_at": "20260518023456_create_tasks_table.sql",
    "set_notes_updated_at": "20260603200906_create_projects_table.sql",
    "apply_event_writes": "20261118214644_apply_event_writes_stale_guard.sql",
}
