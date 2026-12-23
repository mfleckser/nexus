"""Builds the schema the migrations produce, without a database: parses each file
with Postgres's own parser (pglast) and applies its statements in order to the
structures of `fake_schema.py`. Anything it doesn't know (a statement kind, an
option, a CHECK shape) is a MigrationError, never skipped: add support here, and
in the fake if it changes what the database accepts.

SQL inside function bodies is checked for syntax only."""

import re
from dataclasses import replace
from pathlib import Path

from fake_schema import Call, Column, ForeignKey, Table, Trigger, Unique

try:
    from pglast import ast, enums, parse_plpgsql, parse_sql
    from pglast.parser import ParseError
    from pglast.visitors import Visitor
except ImportError as e:
    raise ImportError("pglast is missing: run `pip install -r requirements-dev.txt` in backend/") from e

MIGRATIONS = Path(__file__).resolve().parents[1] / "supabase" / "migrations"

ALTER = enums.AlterTableType
CONSTR = enums.ConstrType
ON_DELETE = {"a": "no action", "r": "restrict", "c": "cascade", "n": "set null", "d": "set default"}
TYPE_NAMES = {"bool": "boolean", "int4": "integer", "int8": "bigint"}
DEFAULT_FUNCTION_TYPES = {"now": "timestamptz", "gen_random_uuid": "uuid"}
LEADING = re.compile(r"(\s|--.*|/\*[\s\S]*?\*/)*")  # whitespace and comments before a statement
BEFORE, UPDATE = 2, 16  # CreateTrigStmt.timing / .events bits
# Set on every constraint of its kind; they don't change what a new row may hold.
CONSTRAINT_NOISE = {"contype", "conname", "initially_valid", "skip_validation"}


class MigrationError(Exception):
    pass


def build(files) -> tuple[dict[str, Table], dict[str, str]]:
    """({table name: Table}, {function name: migration file that last defined it})."""
    schema = _Schema()
    versions = set()
    for path in sorted(files, key=lambda p: p.name):
        version = re.fullmatch(r"(\d{14})_\w+\.sql", path.name)
        if not version or version[1] in versions:
            raise MigrationError(f"{path.name}: needs a unique <14 digits>_<name>.sql, or the Supabase CLI skips it")
        versions.add(version[1])
        schema.run(path.name, path.read_text())
    return schema.tables, schema.functions


class _Nodes(Visitor):
    """Every column and table a statement mentions."""

    def __init__(self, node):
        self.columns, self.tables = [], []
        super().__call__(node)

    def visit_ColumnRef(self, _, node):
        self.columns.append(node.fields[-1])

    def visit_RangeVar(self, _, node):
        self.tables.append(node)


def _name(names) -> str:
    """The last part of a possibly schema-qualified name; only public and pg_catalog are used."""
    parts = [n.sval for n in names]
    if len(parts) > 1 and parts[:-1] not in (["public"], ["pg_catalog"]):
        raise MigrationError(f"schema other than public: {'.'.join(parts)}")
    return parts[-1]


def _only(node, *known):
    """Fail if a node uses an option the caller doesn't handle."""
    extra = [f for f in node if f not in known and f != "location" and getattr(node, f) not in (None, False, 0, "\0")]
    if extra:
        raise MigrationError(f"unsupported in {type(node).__name__}: {', '.join(extra)}")


def _type(node) -> str:
    _only(node, "names", "typemod", "arrayBounds")
    name = _name(node.names)
    return TYPE_NAMES.get(name, name) + "[]" * len(node.arrayBounds or ())


def _default(node, type_):
    match node:
        case None | ast.A_Const(isnull=True):
            return None
        case ast.A_Const(val=ast.String(sval="{}")) if type_.endswith("[]"):
            return []
        case ast.A_Const(val=ast.String(sval=value)) if type_ == "text":
            return value
        case ast.A_Const(val=ast.Boolean(boolval=value)) if type_ == "boolean":
            return value
        case ast.FuncCall(args=None) if DEFAULT_FUNCTION_TYPES.get(_name(node.funcname)) == type_:
            return Call(_name(node.funcname))
    raise MigrationError(f"unsupported default for a {type_} column")


def _check(node) -> tuple:
    """A CHECK expression as a fake_schema.py tuple."""
    kinds, bools, nulls = enums.A_Expr_Kind, enums.BoolExprType, enums.NullTestType
    match node:
        case ast.A_Expr(
            kind=kinds.AEXPR_OP,
            name=(ast.String(sval="~"),),
            lexpr=ast.ColumnRef(fields=(ast.String(sval=col),)),
            rexpr=ast.A_Const(val=ast.String(sval=r"\S")),
        ):
            return ("nonblank", col)
        case ast.A_Expr(
            kind=kinds.AEXPR_IN,
            name=(ast.String(sval="="),),  # "<>" is NOT IN
            lexpr=ast.ColumnRef(fields=(ast.String(sval=col),)),
            rexpr=values,
        ) if all(isinstance(v, ast.A_Const) and isinstance(v.val, ast.String) for v in values):
            return ("in", col, frozenset(v.val.sval for v in values))
        case ast.A_Expr(
            kind=kinds.AEXPR_OP,
            name=(ast.String(sval=">"),),
            lexpr=ast.ColumnRef(fields=(ast.String(sval=a),)),
            rexpr=ast.ColumnRef(fields=(ast.String(sval=b),)),
        ):
            return (">", a, b)
        case ast.A_Expr(
            kind=kinds.AEXPR_OP,
            name=(ast.String(sval="="),),
            lexpr=ast.NullTest(nulltesttype=nulls.IS_NULL, arg=ast.ColumnRef(fields=(ast.String(sval=a),))),
            rexpr=ast.NullTest(nulltesttype=nulls.IS_NULL, arg=ast.ColumnRef(fields=(ast.String(sval=b),))),
        ):
            return ("both_or_neither", a, b)
        case ast.BoolExpr(
            boolop=bools.NOT_EXPR,
            args=(
                ast.BoolExpr(
                    boolop=bools.AND_EXPR,
                    args=(
                        ast.NullTest(nulltesttype=nulls.IS_NOT_NULL, arg=ast.ColumnRef(fields=(ast.String(sval=a),))),
                        ast.NullTest(nulltesttype=nulls.IS_NOT_NULL, arg=ast.ColumnRef(fields=(ast.String(sval=b),))),
                    ),
                ),
            ),
        ):
            return ("not_both", a, b)
    raise MigrationError("unsupported CHECK expression")


def check_columns(check) -> set[str]:
    return {c for c in check[1:] if isinstance(c, str)}


class _Schema:
    def __init__(self):
        self.tables: dict[str, Table] = {}
        self.functions: dict[str, str] = {}
        self.signatures: dict[str, list[str]] = {}  # function name -> argument types
        self.indexes: set[str] = set()
        self.file = None

    def run(self, file, sql):
        self.file = file

        def line(offset):
            return sql.count("\n", 0, offset) + 1

        try:
            statements = parse_sql(sql)
        except ParseError as e:
            message, offset = (*e.args, 0)[:2]
            raise MigrationError(f"{file}:{line(offset)}: {message}") from None
        for raw in statements:
            kind = type(raw.stmt).__name__
            start = LEADING.match(sql, raw.stmt_location).end()
            where = f"{file}:{line(start)}: {kind}"
            handler = getattr(self, f"_{kind}", None)
            if handler is None:
                raise MigrationError(f"{where}: statement kind not supported by tests/migration_schema.py")
            try:
                handler(raw.stmt)
                if isinstance(raw.stmt, ast.CreateFunctionStmt):
                    end = raw.stmt_location + raw.stmt_len if raw.stmt_len else None
                    self._check_body(raw.stmt, sql[raw.stmt_location : end])
            except (MigrationError, ParseError) as e:
                raise MigrationError(f"{where}: {e.args[0]}") from None

    # ---- lookups ----

    def _table(self, relation) -> Table:
        if relation.schemaname not in (None, "public"):
            raise MigrationError(f"schema other than public: {relation.schemaname}")
        if relation.relname not in self.tables:
            raise MigrationError(f'table "{relation.relname}" does not exist')
        return self.tables[relation.relname]

    def _require_columns(self, table_name, columns):
        for c in columns:
            if c not in self.tables[table_name].columns:
                raise MigrationError(f'column "{c}" of "{table_name}" does not exist')

    def _require_function(self, names):
        if _name(names) not in self.functions:
            raise MigrationError(f'function "{_name(names)}" does not exist')

    def _require_refs(self, *nodes, tables=()):
        """Columns mentioned anywhere in the nodes exist in a table they mention (or in `tables`)."""
        found = [_Nodes(n) for n in nodes if n is not None]
        known = [*tables, *(self._table(t) for f in found for t in f.tables)]
        for ref in (c for f in found for c in f.columns):
            if isinstance(ref, ast.String) and not any(ref.sval in t.columns for t in known):
                raise MigrationError(f'column "{ref.sval}" does not exist')

    # ---- statements ----

    def _CreateStmt(self, stmt):
        _only(stmt, "relation", "tableElts", "if_not_exists")
        name = stmt.relation.relname
        if stmt.relation.schemaname not in (None, "public"):
            raise MigrationError(f"schema other than public: {stmt.relation.schemaname}")
        if name in self.tables:
            if stmt.if_not_exists:
                return
            raise MigrationError(f'table "{name}" already exists')
        self.tables[name] = Table(columns={}, primary_key=(), row_security=False)
        columns = [e for e in stmt.tableElts if isinstance(e, ast.ColumnDef)]
        constraints = [e for e in stmt.tableElts if isinstance(e, ast.Constraint)]
        if len(columns) + len(constraints) != len(stmt.tableElts):
            raise MigrationError("unsupported table element")
        self._add_columns(name, columns)
        for c in constraints:
            self._add_constraint(name, c)

    def _AlterTableStmt(self, stmt):
        _only(stmt, "relation", "cmds", "objtype")
        if stmt.objtype != enums.ObjectType.OBJECT_TABLE:
            raise MigrationError(f"unsupported ALTER {stmt.objtype.name}")
        name = stmt.relation.relname
        table = self._table(stmt.relation)
        by_kind = {}
        for cmd in stmt.cmds:
            _only(cmd, "subtype", "name", "def_", "missing_ok")
            by_kind.setdefault(cmd.subtype, []).append(cmd)

        # Postgres's order within one ALTER TABLE, whatever order it's written in:
        # drops, new columns, changes to columns, new constraints.
        for cmd in by_kind.pop(ALTER.AT_DropConstraint, []):
            self._drop_constraint(name, cmd)
        for cmd in by_kind.pop(ALTER.AT_DropColumn, []):
            self._drop_column(name, cmd)
        new = by_kind.pop(ALTER.AT_AddColumn, [])
        self._add_columns(name, [c.def_ for c in new if not (c.missing_ok and c.def_.colname in table.columns)])
        constraints = by_kind.pop(ALTER.AT_AddConstraint, [])
        if by_kind.pop(ALTER.AT_EnableRowSecurity, None):
            table.row_security = True
        for cmd in (c for cmds in by_kind.values() for c in cmds):
            if cmd.subtype == ALTER.AT_ColumnDefault:
                self._require_columns(name, [cmd.name])
                change = {"default": _default(cmd.def_, table.columns[cmd.name].type)}
            elif cmd.subtype in (ALTER.AT_SetNotNull, ALTER.AT_DropNotNull):
                self._require_columns(name, [cmd.name])
                change = {"not_null": cmd.subtype == ALTER.AT_SetNotNull}
            else:
                raise MigrationError(f"unsupported ALTER TABLE command {cmd.subtype.name}")
            table.columns[cmd.name] = replace(table.columns[cmd.name], **change)
        for cmd in constraints:
            self._add_constraint(name, cmd.def_)

    def _IndexStmt(self, stmt):
        """Plain indexes don't change what the database accepts."""
        if stmt.unique:
            raise MigrationError("unsupported unique index (a UNIQUE constraint is)")
        _only(stmt, "idxname", "relation", "accessMethod", "indexParams", "whereClause", "if_not_exists")
        table = self._table(stmt.relation)
        if stmt.idxname in self.indexes and not stmt.if_not_exists:
            raise MigrationError(f'index "{stmt.idxname}" already exists')
        if stmt.idxname:
            self.indexes.add(stmt.idxname)
        self._require_columns(stmt.relation.relname, [p.name for p in stmt.indexParams if p.name])
        self._require_refs(*(p.expr for p in stmt.indexParams), stmt.whereClause, tables=[table])

    def _CreateFunctionStmt(self, stmt):
        if stmt.is_procedure:
            raise MigrationError("unsupported procedure")
        name = _name(stmt.funcname)
        if name in self.functions and not stmt.replace:
            raise MigrationError(f'function "{name}" already exists')
        signature = [_type(p.argType) for p in stmt.parameters or ()]
        if self.signatures.setdefault(name, signature) != signature:
            raise MigrationError(f'unsupported overload of function "{name}" (its arguments changed)')
        self.functions[name] = self.file

    def _check_body(self, stmt, sql):
        options = {o.defname: o.arg for o in stmt.options}
        language = options["language"].sval if "language" in options else None
        if language == "plpgsql":
            parse_plpgsql(sql)
        elif language == "sql" and "as" in options:
            parse_sql(options["as"][0].sval)
        else:
            raise MigrationError(f"unsupported function language {language}")

    def _AlterFunctionStmt(self, stmt):
        self._require_function(stmt.func.objname)
        for action in stmt.actions:
            if action.defname != "set" or action.arg.name != "search_path":
                raise MigrationError("unsupported ALTER FUNCTION (only SET search_path is)")

    def _CreateTrigStmt(self, stmt):
        _only(stmt, "trigname", "relation", "funcname", "row", "timing", "events", "columns")
        if not stmt.row or stmt.timing != BEFORE or stmt.events != UPDATE:
            raise MigrationError("unsupported trigger (only BEFORE UPDATE ... FOR EACH ROW is)")
        table = self._table(stmt.relation)
        self._require_function(stmt.funcname)
        columns = tuple(c.sval for c in stmt.columns or ())
        self._require_columns(stmt.relation.relname, columns)
        self._add(table.triggers, stmt.trigname, Trigger(_name(stmt.funcname), columns))

    def _UpdateStmt(self, stmt):
        """A backfill: no effect on the schema, but its columns have to exist."""
        table = self._table(stmt.relation)
        targets = [t.name for t in stmt.targetList]
        self._require_columns(stmt.relation.relname, targets)
        for c in targets:
            if table.columns[c].generated:
                raise MigrationError(f'column "{c}" is a generated column')
        self._require_refs(stmt)

    def _GrantStmt(self, stmt):
        if stmt.objtype != enums.ObjectType.OBJECT_FUNCTION:
            raise MigrationError(f"unsupported grant on {stmt.objtype.name}")
        for function in stmt.objects:
            self._require_function(function.objname)
        if not stmt.is_grant and any(g.rolename == "service_role" for g in stmt.grantees):
            raise MigrationError("unsupported revoke from service_role, the role the backend uses")

    def _NotifyStmt(self, stmt):
        pass  # tells PostgREST to reload its schema cache

    # ---- columns and constraints ----

    @staticmethod
    def _add(named, name, value):
        if name in named:
            raise MigrationError(f'"{name}" already exists')
        named[name] = value

    def _add_columns(self, table_name, defs):
        """Add all the columns, then their inline constraints."""
        table = self.tables[table_name]
        constraints = []
        for d in defs:
            _only(d, "colname", "typeName", "is_local", "constraints")
            type_, extra = _type(d.typeName), {}
            for c in d.constraints or ():
                if c.contype == CONSTR.CONSTR_NOTNULL:
                    extra["not_null"] = True
                elif c.contype == CONSTR.CONSTR_DEFAULT:
                    extra["default"] = _default(c.raw_expr, type_)
                elif c.contype == CONSTR.CONSTR_GENERATED:
                    extra["generated"] = self._generated(c)
                elif c.contype != CONSTR.CONSTR_NULL:
                    constraints.append((d.colname, c))
            self._add(table.columns, d.colname, Column(type_, **extra))
        for d in defs:
            if generated := table.columns[d.colname].generated:
                self._require_columns(table_name, check_columns(generated))
        for column, c in constraints:
            self._add_constraint(table_name, c, column)

    @staticmethod
    def _generated(c):
        match c.raw_expr:
            case ast.CoalesceExpr(args=(expr, ast.A_Const(val=ast.Boolean(boolval=False)))) if (
                _check(expr)[0] == "nonblank"
            ):
                return _check(expr)
        raise MigrationError("unsupported generated column expression")

    def _add_constraint(self, table_name, c, column=None):
        """`column`: the one it's written on, for an inline constraint."""
        table = self.tables[table_name]

        def name(columns, suffix):  # as Postgres names an unnamed one
            return c.conname or "_".join([table_name, *columns, suffix])

        constraint_names = {*table.checks, *table.unique, *table.foreign_keys}
        if c.contype == CONSTR.CONSTR_CHECK:
            _only(c, *CONSTRAINT_NOISE, "raw_expr")
            check = _check(c.raw_expr)
            columns = check_columns(check)
            self._require_columns(table_name, columns)
            types = {table.columns[col].type for col in columns}
            if len(types) > 1 and check[0] == ">" or types != {"text"} and check[0] in ("nonblank", "in"):
                raise MigrationError(f"unsupported CHECK on columns of type {', '.join(sorted(types))}")
            key, value, group = name(columns if len(columns) == 1 else (), "check"), check, table.checks
        elif c.contype in (CONSTR.CONSTR_PRIMARY, CONSTR.CONSTR_UNIQUE):
            _only(c, *CONSTRAINT_NOISE, "keys", "deferrable")
            columns = (column,) if column else tuple(k.sval for k in c.keys)
            if c.contype == CONSTR.CONSTR_PRIMARY:
                if table.primary_key or c.deferrable or c.conname:
                    raise MigrationError("unsupported primary key (a second, deferrable or named one)")
                self._require_columns(table_name, columns)
                table.primary_key = columns
                for k in columns:
                    table.columns[k] = replace(table.columns[k], not_null=True)
                return
            key, value, group = name(columns, "key"), Unique(columns, c.deferrable), table.unique
        elif c.contype == CONSTR.CONSTR_FOREIGN:
            _only(
                c, *CONSTRAINT_NOISE, "fk_attrs", "pktable", "pk_attrs", "fk_matchtype", "fk_upd_action",
                "fk_del_action",
            )  # fmt: skip
            columns = (column,) if column else tuple(k.sval for k in c.fk_attrs)
            parent = self._table(c.pktable)
            target = tuple(k.sval for k in c.pk_attrs or ()) or parent.primary_key
            if len(columns) != 1 or target != ("id",) or parent.primary_key != ("id",):
                raise MigrationError("unsupported foreign key (only one column referencing a parent's id is)")
            if c.fk_matchtype != "s" or c.fk_upd_action != "a":
                raise MigrationError("unsupported foreign key MATCH / ON UPDATE")
            self._require_columns(table_name, columns)
            if table.columns[columns[0]].type != parent.columns["id"].type:
                raise MigrationError(f'column "{columns[0]}" and "{c.pktable.relname}.id" have different types')
            value = ForeignKey(columns[0], c.pktable.relname, ON_DELETE[c.fk_del_action])
            key, group = name(columns, "fkey"), table.foreign_keys
        else:
            raise MigrationError(f"unsupported constraint {c.contype.name}")
        self._require_columns(table_name, columns)
        if key in constraint_names:
            raise MigrationError(f'constraint "{key}" already exists')
        group[key] = value

    def _drop_constraint(self, table_name, cmd):
        table = self.tables[table_name]
        for group in (table.checks, table.unique, table.foreign_keys):
            if group.pop(cmd.name, None):
                return
        if not cmd.missing_ok:
            raise MigrationError(f'constraint "{cmd.name}" of "{table_name}" does not exist')

    def _drop_column(self, table_name, cmd):
        """Also drops the table's constraints on the column, as Postgres does."""
        table, name = self.tables[table_name], cmd.name
        if name not in table.columns and cmd.missing_ok:
            return
        self._require_columns(table_name, [name])
        generated = [c.generated for c in table.columns.values() if c.generated]
        if (
            name in table.primary_key
            or any(name in check_columns(g) for g in generated)
            or any(name in t.columns for t in table.triggers.values())
        ):
            raise MigrationError(f'column "{name}" of "{table_name}" is still used by a key, column or trigger')
        del table.columns[name]
        table.checks = {k: c for k, c in table.checks.items() if name not in check_columns(c)}
        table.unique = {k: u for k, u in table.unique.items() if name not in u.columns}
        table.foreign_keys = {k: fk for k, fk in table.foreign_keys.items() if fk.column != name}


def differences(migrations: dict[str, Table], fake: dict[str, Table]) -> list[str]:
    """One line per table, column or constraint on which the two disagree."""
    out = []

    def compare(what, ours, theirs):
        for key in sorted({*ours, *theirs}):
            a, b = ours.get(key), theirs.get(key)
            if a is None:
                out.append(f"{what}{key}: in the fake, but no migration creates it")
            elif b is None:
                out.append(f"{what}{key}: in the migrations, but missing from the fake: {a}")
            elif a != b:
                out.append(f"{what}{key}: the migrations say {a}, the fake says {b}")

    for name in sorted({*migrations, *fake}):
        if name not in fake:
            out.append(f"table {name}: in the migrations, but missing from the fake")
        elif name not in migrations:
            out.append(f"table {name}: in the fake, but no migration creates it")
        else:
            a, b = migrations[name], fake[name]
            compare(f"column {name}.", a.columns, b.columns)
            compare(f"check on {name}, ", a.checks, b.checks)
            compare(f"unique constraint on {name}, ", a.unique, b.unique)
            compare(f"foreign key on {name}, ", a.foreign_keys, b.foreign_keys)
            compare(f"trigger on {name}, ", a.triggers, b.triggers)
            if a.row_security != b.row_security:
                out.append(f"row level security on {name}: on in the {'migrations' if a.row_security else 'fake'} only")
            if a.primary_key != b.primary_key:
                out.append(f"primary key of {name}: the migrations say {a.primary_key}, the fake says {b.primary_key}")
    return out
