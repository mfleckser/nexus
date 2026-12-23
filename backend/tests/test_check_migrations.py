"""scripts/check_migrations.py, run in a throwaway git repo."""

import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_migrations.py"
FIRST, SECOND, THIRD = (f"2026010{n}000000_m.sql" for n in (1, 2, 3))


class CheckMigrationsTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repo = Path(folder.name)
        self.migrations = self.repo / "backend" / "supabase" / "migrations"
        self.migrations.mkdir(parents=True)
        self.git("init", "-q", "-b", "main")
        self.commit({FIRST: "1", SECOND: "2"})
        self.git("checkout", "-q", "-b", "work")

    def git(self, *args):
        settings = ("user.name=t", "user.email=t@example.com", "commit.gpgsign=false", "core.hooksPath=/dev/null")
        flags = [flag for setting in settings for flag in ("-c", setting)]
        subprocess.run(["git", *flags, *args], cwd=self.repo, check=True, capture_output=True)

    def commit(self, files):
        """Write (or, for None, delete) migrations and commit."""
        for name, sql in files.items():
            path = self.migrations / name
            path.unlink() if sql is None else path.write_text(sql)
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", "m")

    def assert_check(self, *messages, base="main"):
        """The script fails with one line per message, or passes if there are none."""
        res = subprocess.run([sys.executable, SCRIPT, base], cwd=self.repo, capture_output=True, text=True)
        lines = res.stderr.splitlines()
        self.assertEqual((res.returncode, len(lines)), (1 if messages else 0, len(messages)), res.stderr)
        for line, message in zip(lines, messages, strict=True):
            self.assertRegex(line, message)

    def test_no_changes_and_additions_pass(self):
        self.assert_check()
        self.commit({THIRD: "3"})
        self.assert_check()

    def test_edit_rename_and_delete_fail(self):
        self.commit({FIRST: "edited"})
        self.assert_check(f"{FIRST} .*can't be edited")
        self.commit({FIRST: None})
        self.assert_check(f"{FIRST} .*can't be deleted")
        self.commit({FIRST: "1", SECOND: None, THIRD: "2"})
        self.assert_check(f"{SECOND} .*can't be deleted or renamed")

    def test_new_ones_sort_last(self):
        self.commit({"20260101120000_between.sql": "x"})
        self.assert_check("must sort after main's last migration")
        self.commit({"20260101120000_between.sql": None, "20260102000000_same.sql": "x"})
        self.assert_check("must sort after main's last migration")
        self.commit({"20260102000000_same.sql": None, "later.sql": "x"})
        self.assert_check("name it")

    def test_base_moving_on(self):
        self.git("checkout", "-q", "main")
        self.commit({THIRD: "3"})
        self.git("checkout", "-q", "work")
        self.assert_check()  # behind, but changed nothing
        self.commit({"20260102120000_mine.sql": "x"})
        self.assert_check("must sort after main's last migration")

    def test_unknown_base_fails(self):
        self.assert_check("failed: ", base="nope")


if __name__ == "__main__":
    unittest.main()
