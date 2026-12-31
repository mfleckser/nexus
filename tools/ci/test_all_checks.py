import unittest

import all_checks

WORKFLOW = """
name: CI
on:
  push:
jobs: # all of them
  # a comment
  lint:
    name: Lint
    steps:
      - run: x
  ui-mobile:
    name: UI
  all-checks:
    needs: [lint, ui-mobile]
defaults:
  run:
    shell: bash
"""
OK = {"result": "success"}


class AllChecksTest(unittest.TestCase):
    def problems(self, **needs):
        needs = {job.replace("_", "-"): need for job, need in needs.items()}
        return all_checks.problems(WORKFLOW, needs, "all-checks")

    def test_passes_when_every_job_is_needed_and_succeeded(self):
        self.assertEqual(self.problems(lint=OK, ui_mobile=OK), [])

    def test_a_job_missing_from_needs_fails(self):
        self.assertEqual(
            self.problems(lint=OK), ["ui-mobile isn't in the `needs` of all-checks"]
        )

    def test_a_job_that_did_not_succeed_fails(self):
        for result in ("failure", "cancelled", "skipped"):
            with self.subTest(result):
                self.assertEqual(
                    self.problems(lint=OK, ui_mobile={"result": result}),
                    [f"ui-mobile: {result}"],
                )

    def test_reads_the_real_workflow(self):
        jobs = all_checks.job_ids(all_checks.WORKFLOW.read_text())
        self.assertLessEqual({"python-lint", "ui", "ui-mobile", "all-checks"}, jobs)


if __name__ == "__main__":
    unittest.main()
