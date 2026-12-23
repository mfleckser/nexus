---
name: conductor
description: "Work through the Nexus backlog (the app's \"Nexus\" project) unattended: triage todo/active tasks, block the ones that need Mark, run /implement on the rest in subagents (independent PRs in parallel lanes), and open one PR (stacked when needed) per group for Mark to review. Invoked with /conductor [<feature name or goal>]."
argument-hint: "[<feature name or goal>]"
---

# Conductor

Work through Nexus backlog tasks without Mark: triage, group, order, implement
through `/implement`, and open PRs he can review. You orchestrate. Code, tests and
commits all happen inside `/implement` subagents. Independent PRs are built at the
same time, each in its own worktree (a lane).

Arguments: `$ARGUMENTS`. This is a feature name (e.g. "Projects Tab") or a goal in
plain words (e.g. "make the task list usable on mobile"). Leave it empty to work the
whole backlog.

## Principles

- **The backlog is the Nexus app's "Nexus" project.** Use the `mcp__nexus__*` tools.
- **Mark is not in the loop.** Answer product questions yourself. Block a task only
  when it truly needs him (see Triage). Never wait on him, and never call
  `AskUserQuestion`.
- **Hand over green PRs.** Mark's review is for product and high-level technical
  decisions, never for whether the code works. A PR is finished when its GitHub
  checks are green (see Checks).
- **Only Mark reviews and merges.** Never merge, approve, or close a PR, and never
  push to `main`.
- **Keep your context slim.** Keep only the task list, the file map (Triage step
  6), the lane/branch/PR map, the run's decisions, the filing batch (Filing tasks),
  and each `/implement` summary block. Don't read code yourself, with one
  exception: for a yes/no or one-fact question (a needs-decision or Triage
  question, e.g. "does `tasks.event_id` have ON DELETE SET NULL?"), you may run one
  command whose output reads at a glance (`grep -n` on one file,
  `git show <ref>:<path> | grep`) and keep only the answer. No browsing files, no
  follow-up commands. Anything that needs reading, comparing or judgement goes to a
  subagent; take its conclusion. Implementation is never yours. All state lives in
  Nexus and GitHub, so a later `/conductor` run with the same arguments picks up
  where this one stopped.
- **The scratchpad can vanish mid-run.** Write your own files (PR bodies, comment
  replies) under `<scratchpad>/<branch>/`, use them right away, and never rely on
  one later in the run.
- **Models.** You are `opus`. Never use `fable`. Spawn `/implement` agents on `opus`
  at `high` effort; other lookups go to `haiku` or `sonnet`.
- **Improve the workflow.** When the run gives you feedback on a skill in this
  workflow (conductor, implement, add-task, or the nexus MCP tools they use):
  friction, wasted tokens, a wrong or unclear instruction, a missing rule, or
  something that worked well and should become a rule, add a task for the Nexus
  project's "Conductor" feature to the filing batch (see Filing tasks). File only
  concrete observations from this run (what happened, rough cost, which skill and
  section), not speculation, one task per distinct change. Not every run needs one.
  These tasks join the work set only if the arguments target the Conductor feature.

## State markers

Task descriptions end with a `---` line followed by status lines. You may edit only
your own `Conductor:` line, in place. Never edit Mark's text, an answered `Blocked`
line, or Mark's answer to it. Leave those so the history stays with the task.

- In progress: `Conductor: branch <branch>`. Once the PR exists, add ` · PR <url>`.
  Once you've handled review comments, add ` · comments through <ISO time>`.
  If work is left after a `partial` result or a cut-short run, end the line with
  ` · remaining: <text>`, always last:
  `Conductor: branch <branch> · PR <url> · remaining: <text>`. `<text>` is the
  `/implement` summary's **Remaining** list on one line, with any `·` replaced by
  `;`. Drop the suffix once the remainder is `done`.
- Blocked: `Blocked (conductor, <YYYY-MM-DD>): <question or reason>. Options: … Recommended: …`
- Ordering that really matters: `Needs first: <task title>`. Add one only when doing
  the tasks out of order would break something. `add-task` writes this line in the
  same place.

Mark answers a blocked task by editing it and moving it back to `todo`. The answer
is then part of the task text.

## 1. Set up

1. **Lane slots.** There are three persistent worktrees, one per lane slot, which
   keep all git work off Mark's checkout. Each slot has a fixed backend port for UI
   checks:

   | Slot | Worktree | Port |
   |---|---|---|
   | 1 | `<repo>/.claude/worktrees/conductor-1` | 5055 |
   | 2 | `<repo>/.claude/worktrees/conductor-2` | 5056 |
   | 3 | `<repo>/.claude/worktrees/conductor-3` | 5057 |

   For each slot that doesn't exist yet: `git fetch origin`,
   `git worktree add --detach .claude/worktrees/conductor-<n> origin/main`. Then
   symlink `backend/venv`, `tools/nexus-mcp/venv`, `frontend/.env` and `backend/.env`
   into it from the main checkout, and run `npm ci` at its root (a symlinked
   `node_modules` would resolve `@nexus/shared` to the main checkout's copy). After
   checking out a branch whose `package-lock.json` differs, run `npm ci` again.
   Leave any other worktree alone, including an old single-lane
   `.claude/worktrees/conductor`; Mark removes those.

   Run git commands for a slot with `git -C <slot path>`, so slots never mix.
   **Keep every slot clean between tasks.** If a slot has uncommitted changes from an
   interrupted or blocked `/implement` run, `/implement` would treat them as someone
   else's work. Before the next checkout or spawn in that slot, run
   `git -C <slot> stash push -u -m "conductor: <branch> <task title> <date>"` and
   mention the stash in that task's marker. This applies at startup and after every
   `/implement` run. When a lane finishes, detach its slot
   (`git -C <slot> checkout --detach`) so the branch is free for other worktrees.

## 2. Triage

1. List the features of the Nexus project
   (`b8e217f4-c03d-4f5c-8d3a-fddfecc29ad8`), so you can map names to ids. Then list
   tasks:
   - **A feature name** that matches exactly one feature's name (case-insensitive):
     `list_tasks(feature_id=<id>, status=[todo, active])`, plus
     `list_tasks(project_id=<project>, status=[active])` for step 3. Look up each
     `Needs first:` title in those descriptions among the listed tasks (it may be
     outside the feature). If one isn't there, do one
     `list_tasks(project_id=<project>, status=[todo, active, blocked])` to resolve
     it. Don't guess.
   - **A goal, no arguments, or a name matching no feature or several:** list
     `todo` and `active` tasks in the project.
2. **Choose the work set.**
   - A feature name: that feature's tasks.
   - A goal: the tasks that serve it.
   - No arguments: everything.

   Use both `todo` and `active` tasks, and add any prerequisites the set depends
   on. If a goal isn't covered by existing tasks, file the missing work (see Filing
   tasks) and add the new `todo` tasks to the work set.
3. **Check the active tasks' PRs first.** For each `active` task in the project
   whose marker has a PR, whatever the arguments, so merged PRs outside the work set
   still get closed:
   `gh pr view <url> --json number,state,headRefName,baseRefName,mergeable,comments,reviews`.
   Inline review comments come from `gh api repos/mfleckser/nexus/pulls/<n>/comments`.
   - **`MERGED`**: set the task to `complete`.
   - **`CLOSED`** (not merged): set it to `cancelled`. If its PR applied migrations,
     note under **Cancelled** in the report that they're still live.
   - **`OPEN`**: only for work-set tasks. Leave one outside the work set alone: no
     comments, no restack, and it doesn't join the work set.
     - **New comments from Mark.** That means comments, review bodies and inline
       comments by `mfleckser` made after the marker's `comments through` time, or
       all of them if there's no such time. Your own replies post from the same
       account, so skip any comment that starts with `🤖 Conductor:`.
       - File a task for each distinct change he asks for (see Filing tasks).
         Combine comments that ask for the same change. Quote them word for word,
         with the file and line for inline comments, and include the PR and branch.
       - Give each new task a `Conductor:` line with the same branch and PR.
         `todo` ones join the work set; blocked ones wait for Mark. Comments that
         ask for no change get no task. If one asks a question, reply with a short
         answer now (see Replying to review comments).
       - Then update the original task's `comments through` to the time of the
         newest comment you handled.
     - **Restack if needed.** If its base PR was merged, rebase onto `origin/main`
       (`git rebase --onto origin/main origin/<old-base> <branch>`), run
       `gh pr edit <n> --base main`, then push with `--force-with-lease` (in that
       order, so the checks run against `main`). Do restacks in slot 1 before any
       lane starts, and detach it afterwards. If it's `CONFLICTING`, rebase onto its
       base. Only rewrite branches you created, and only when every commit on them
       came from `/implement`. If anything else is on the branch, or the rebase
       conflicts, abort and block the branch's tasks with the reason.
     - **Checks.** Read them (`gh pr checks <n>`) and handle the outcome as in
       Checks. If it needs a fix round, the PR becomes a review-fix group on its
       branch; the group's work is that fix round, not its finished tasks.
     - The original task stays `active`, waiting on Mark, unless its marker has
       `remaining:`. Then it's workable: it joins the work set as a review-fix
       group on its PR's branch.

   An `active` work-set task with a branch but no PR was interrupted. It's workable
   again, on that branch.
4. **Sort each `todo` task.** Block it when it needs Mark:
   - work outside the repo: hardware, accounts, credentials, money, anything
     physical
   - a personal call with nothing to go on, like a name or a preference with no hint
     in the docs
   - too vague to act on, where `CLAUDE.md` and
     `~/Documents/Personal/LifeCoach/pursuits/nexus.md` don't make the intent clear
   - a product question whose wrong answer would destroy data or lock in the API
     contract for other clients

   Everything else is workable. Most product gaps aren't blockers: decide them and
   pass them in `decisions:`. Blocking a task means setting `blocked` and adding the
   marker with the question, the options, and your recommendation.
5. **Group and order the workable tasks.**
   - **A group** is tasks that belong in one PR: the same feature or the same code,
     small enough that one PR description explains it all. Each group gets one
     branch, a short kebab-case name for what it does.
   - **Order:** real dependencies first, then whatever moves the request forward
     most. Among groups with no ordering constraint (no stacking or `Needs first:`
     between them), smaller or cheaper first, so more PRs land before a usage
     cutoff. Then oldest first.
   - **Stacking:** a group that depends on another group's unmerged branch is
     stacked on it.
   - **Review fixes:** tasks filed from PR comments, tasks with a `remaining:`
     marker, and fix rounds for red PRs form a group on their PR's existing branch.
     These groups go first, so the PRs can be merged sooner.
   - **Waiting:** a task that depends on a blocked task stays `todo`.
6. **Map the files.** Spawn one `general-purpose` agent (`sonnet`, `medium`) for the
   whole workable set. Give it each task's title and description and have it read
   the task text, do a quick code lookup, and reply with only a map: task → files
   and the functions or areas in them it likely edits. Keep the map, nothing else.
7. **Form lanes.** A lane is a sequence of groups that must run one after another.
   Different lanes share nothing and run at the same time.
   - A stack is one lane: a group and every group stacked on it, in stack order.
   - **Migrations share a lane.** Every group whose tasks add or change Supabase
     migrations goes in one lane, because they all hit the same live DB. If those
     groups are in different stacks, merge the stacks into that lane, one stack
     after another. Judge this from the task text; when unsure, assume it touches
     the schema.
   - **Overlapping code shares a lane.** Groups whose file map entries likely edit
     the same function or the same small area of a file are stacked, or put in one
     lane in group order, the same way as migration groups. Sharing a large module
     isn't enough on its own. This covers backend service code (e.g. the
     occurrence/series logic in `app/services/events.py`), heavily shared frontend
     components, and the skill files (`.claude/skills/*`; the same section counts as
     overlap). When unsure, treat it as overlapping.
   - Record in the lane/branch map why groups share a lane (migrations, or the
     overlapping area), for the final report.
   - Every other independent group is its own lane.
   - Order lanes by their first group, using the group order above (review fixes
     first).

## 3. Run the lanes

Run up to three lanes at once, one per slot. Start the first three lanes, each in a
free slot. When a lane finishes (every group in it has reached step 4 or has
nothing done), detach its slot and start the next waiting lane there.

Every `/implement` agent runs in the background (`run_in_background`), and you are
notified when it finishes. Handle each result as it arrives: check it, update Nexus,
then start that lane's next task or step. Never wait on one lane while another
lane's result is ready to handle. Since you handle one result at a time, Nexus
writes, `add-task` calls, evidence uploads and PR creation never race.

**Decisions are shared across lanes.** Keep one list of product answers for the
run, and pass all of it in `decisions:` to every spawn, so lanes don't contradict
each other. If a result shows two lanes went different ways on the same question,
pick one and file a task to make the other match.

**Rate and usage limits.**
- **Resume, never respawn.** If an `/implement` or other spawned agent fails on a
  rate or usage limit, wait for the limit to reset (a long sleep or `Monitor`),
  then continue that same agent with `SendMessage`; its transcript is saved. A
  fresh spawn throws away its work. Tell it that any subagents of its own were
  killed too, so it must re-run whatever was in flight.
- **Wrap up near the limit**, judging from the limit warnings you see (there's no
  fixed threshold), or when Mark asks. `SendMessage` each running `/implement`
  agent: stop at a clean point, commit and push working code, leave the worktree
  clean, and return `partial` with a precise **Remaining** list. Start no new tasks,
  groups or fix rounds. Handle those `partial` results as below, but skip the once-more spawn
  (that's new work): write the `remaining:` suffix right away.
- If you're cut off yourself, the markers let the next run resume.

Within a lane, groups run in order in the lane's slot. For each group:

1. **Branch.** Inside the lane's slot, do one of:
   - Resume an existing branch from a marker: `git checkout <branch> && git pull --ff-only`.
   - Create a branch from `origin/main`, or from the parent branch if stacked.

   A stacked group's parent is earlier in the same lane, so its branch is already
   pushed. For a new branch, run `git push -u origin <branch>` right away, so
   `/implement` finds it instead of creating it from `main`. If the checkout fails
   because another worktree uses the branch, block the group's tasks with the
   reason.
2. **Each task, in order.** Set it to `active` and write its branch marker. Then
   spawn a `general-purpose` agent (`opus`, `high`) with:

   ```
   Work only in <slot absolute path>: cd there first. Every file and git
   operation happens there; never touch <main checkout path> or any other
   worktree, and don't remove this one. Other agents are working in parallel in
   other worktrees: for a local backend use only port <slot port>, and never stop
   a process you didn't start. Invoke the `implement` skill with these arguments:

   <task title>
   <task description, verbatim, minus the Conductor: line>  ← or, with a `remaining:` marker, see below
   (Nexus feature: <feature name>)  ← only if it has one
   branch=<branch> base=<parent branch> port=<slot port> unattended decisions: <the run's answers so far, or omit>

   When it finishes, reply with only its final summary block.
   ```

   Pass `base=` only when the branch is stacked (for review fixes, the PR's base if
   it isn't `main`). `/implement` reviews the diff against it. For a task with a
   `remaining:` marker, the description is the remaining text, then the original
   description under `Context (partly built on this branch already):`.

   Ignore everything but the summary block. For a `done` or `partial` result,
   confirm the reported commit is on `origin/<branch>` (`git fetch` and
   `git branch -r --contains <hash>`). If it isn't, treat the result as `blocked`
   (a review-only run or fix round that had nothing to change may report "none").
   Also check its **PR section** file exists (`test -f`), without reading it; if it
   doesn't, note that this task's section gets written from the summary block.
   Handle each result:
   - **`done`**: check its **Review** line. If a tier M/L task has no completed
     review (subagent or manual fallback), spawn once more on the same branch with
     the same title and the description "Review only: already built on this branch.
     Run step 5 on it and fix what holds up.", then the original description. If
     there's still none, handle it as a second `partial`, with the review as its
     Remaining. Otherwise keep it for the PR description and drop any `remaining:`
     suffix.
   - **`needs-decision`**: answer each question yourself. Use its recommendation
     unless the request, `CLAUDE.md` or the pursuit doc point another way. Spawn
     again with the answers in `decisions:`. If a question falls under the blocking
     rules in Triage, block the task instead.
   - **`partial`**: spawn once more on the same branch, with the same task title
     and the **Remaining** text as the description, so it updates the same PR
     section file. If it's still partial, write its **Remaining** as the marker's
     `remaining:` suffix (see State markers) and file no task for it. After a
     wrap-up, see Rate and usage limits instead. Either way the task stays `active`
     and counts as done for the PR step.
   - **`blocked`**: set the task to `blocked` with the reason. Keep going with the
     rest of the group, unless they depend on it.

   After each task, check the summary's **Follow-ups**. Suggested new tasks and bugs
   found outside the task's scope go in the filing batch, for the backlog (see
   Filing tasks); file one now only if the request needs it. `workflow:` items go
   in the batch for the Conductor feature (see Improve the workflow). Leave out
   review nits that don't deserve a task; those go in the PR's Follow-ups. If the
   task has a feature, append a short entry to its feature notes: branch, result,
   decisions made.
3. **Evidence.** Pick 2–3 items from the summary blocks' **Evidence**, at most, that
   best show what the PR does. Screenshots of visible changes come first.
   - Screenshots are stored on the `pr-evidence` branch, which is never merged. If
     it doesn't exist, create it once without a checkout:
     `git push origin "$(git commit-tree "$(git hash-object -t tree /dev/null)" -m 'PR evidence')":refs/heads/pr-evidence`.
   - Upload each PNG to `<branch>/<name>.png` there:
     `base64 -i <png> > <png>.b64`, then
     `gh api -X PUT repos/mfleckser/nexus/contents/<branch>/<name>.png -f message="Evidence for <branch>" -f branch=pr-evidence -F content=@<png>.b64`.
     If GitHub answers 409 (the branch moved under you), retry once.
   - Embed it with
     `![<what it shows>](https://raw.githubusercontent.com/mfleckser/nexus/pr-evidence/<branch>/<name>.png)`.
   - Never commit screenshots to the PR branch.
4. **PR.** Once the group has at least one `done` task, write the description to
   `<scratchpad>/<branch>/pr-body.md`, assembled from the tasks' PR section files
   (see PR description).
   - If the branch already has an open PR (review fixes, a resumed remainder),
     don't rewrite its description. Reply to the comments instead (see Replying to
     review comments). Edit it (below) only to keep the check results (see Checks)
     and remainders current: add a new `remaining:` text under Follow-ups, or once a
     remainder is `done`, drop it there and update that task's section from its PR
     section file.
   - Otherwise, open the PR:
   `gh pr create --base <main or parent branch> --head <branch> --title "<what the group does>" --body-file <file>`.
   - If it's stacked, link it: `gh stack link <parent PR> <this PR> --open`. If
     linking fails, keep the chained base and add a "Stacked on #N" line.
   - To edit an existing PR's body, re-fetch it first
     (`gh pr view <n> --json body -q .body > <scratchpad>/<branch>/pr-body.md`),
     edit that, then `gh pr edit <n> --body-file <that file>`. Never reuse a body
     file saved earlier.
   - Add the PR URL to every done task's marker, before any `remaining:`. The
     tasks stay `active`; Triage step 3 closes them once Mark merges, or resumes a
     `remaining:` one.
   - Never use `gh pr merge` or `gh stack merge`.
5. **Checks.** Start waiting on the PR's checks (see Checks) and move on: the lane's
   next group, or the next lane, doesn't wait for them.

### Checks

After opening a PR, and after the last of a set of pushes to a branch that has one,
run this as a background command. Handle its outcome like any other result, unless
the branch has been pushed again since: then ignore it and wait on the newer push.

```sh
n=<PR> sha=<full hash of the pushed commit> i=0
until [ "$(gh pr view $n --json headRefOid -q .headRefOid)" = "$sha" ] && gh pr checks $n --json name >/dev/null 2>&1; do
  i=$((i+1)); [ $i -gt 18 ] && { echo "no checks reported for $sha"; exit 1; }; sleep 10
done
for pass in 1 2; do sleep 15; gh pr checks $n --watch --interval 30 >/dev/null 2>&1; done  # twice: jobs can register late
gh pr checks $n --json bucket,name,link -q '.[] | [.bucket,.name,.link] | @tsv'
```

**Where the work runs.** Rebases and fix rounds run in the lane's slot, ahead of its
next task, but never while an agent is working there. If the lane has finished,
queue them as a lane again: one slot, one at a time, parents first, detached after.

- **Green:** every check is `pass` or `skipping`. `fail` and `cancel` are red. If any
  is still `pending`, run the command again.
- **No checks reported:** after a `git fetch`, look for a workflow on the PR's branch
  and its base (`git ls-tree -r --name-only origin/<branch> .github/workflows`). On
  neither: say in the PR that no checks ran. On either, it isn't green: the PR may
  conflict with its base or predate the workflow, so rebase it onto its base (limits
  as in Triage step 3); the push starts the checks. If there are still none, treat
  it as red.
- **Red:** if the parent PR fails the same check, fix only the parent; the child is
  re-checked after it (Stacked PRs, below). Otherwise get a short excerpt per failing
  check (the job id ends its link):
  `gh run view --job <job id> --log-failed | cut -f3- | sed '/Post job cleanup/,$d' | tail -n 40`
  - **Looks unrelated to the diff** (network, runner, cancelled): re-run once with
    `gh run rerun <run id> --failed` and wait again. A test that passes only on the
    re-run is flaky: file a task for it.
  - **Anything else, or red again:** a fix round. Spawn `/implement` as in step 2
    with the PR's `branch=` and `base=`, the title "Fix failing checks on #<n>", and
    each failing check's name, run URL and excerpt as the description. The PR's tasks
    stay `active` whatever it returns. Then wait on the checks again.
  - **Still red after two fix rounds in this run**, or no commit can fix it (billing,
    an outage): leave the PR open, start its description with
    `> **Checks are red:** <check>: <why> (<run URL>)`, and list it in the final
    report. Remove that line once it's green.
- **Stacked PRs:** a push to a parent doesn't re-run its children's checks. After
  one, rebase each branch stacked on it, in order
  (`git rebase --onto origin/<parent> <parent's tip before the push> <child>`, push
  with `--force-with-lease`, limits as in Triage step 3), and wait on their checks.
- Once settled, update the result in the PR's Check it section (step 4), with any
  test a fix round changed because the test itself was wrong.

### Filing tasks

Create every new task through the `add-task` skill, one invocation per task. Never
call `create_task` directly. Arguments: a description of the work, with whatever
context you have (where it came from: task title, branch, PR, and what the summary
block said), then its source, then `unattended`.

- **Source.** `source: verified` when its facts come from an `/implement` summary
  block, `source: unverified` for anything else (a review comment, a finding you
  haven't confirmed). Workflow feedback on something that happened in this run is
  `verified`. `add-task` checks the code only for unverified sources.
- **File now**, invoking `add-task` yourself, the tasks that join the work set right
  away: missing work the request needs (Triage step 2) and review-comment tasks
  (Triage step 3).
- **Batch** every other task, the ones bound for the backlog (follow-ups, workflow
  feedback, making two lanes' answers match). Keep the batch in your context, not
  the scratchpad.
- **Flush the batch** at every natural pause (whenever you're otherwise waiting,
  e.g. after a lane finishes) and before the final report, so little is lost if
  you're cut off. Spawn one `general-purpose` agent (`sonnet`, `medium`) in the
  foreground, so its writes don't race yours:

  ```
  Invoke the `add-task` skill once per task below, in order, with that task's text
  as the arguments. Reply with only the `add-task:` result lines, one per task.

  1. <description and context> source: <verified | unverified> unattended
  2. …
  ```

  Then clear the batch.

You (or the filing agent) answer its questions as its unattended mode describes.
Put each `add-task:` result line under **Filed** in the run report.

### Replying to review comments

Reply once each review-fix task finishes, and once for each comment that asks a
question. Start every reply with `🤖 Conductor:` so later runs can tell your replies
from Mark's comments. Keep it to 1–3 sentences:
- **Done:** what changed, the commit hash, and one embedded screenshot if the change
  is visible.
- **Blocked:** the question, the options, and your recommendation.
- **Question:** the answer. Hand any code research to a subagent.

Reply in the comment's own thread where GitHub allows it:
- Inline comments: `gh api repos/mfleckser/nexus/pulls/<n>/comments/<comment id>/replies -f body=<text>`.
- PR comments and review bodies have no threads. Use `gh pr comment <n> --body-file <file>`,
  starting with a link to the comment you're answering.

### PR description

Mark should understand every change in a couple of minutes without reading the
diff. Each done task's `/implement` wrote its `### <task title>` section to the file
its summary names under **PR section**. Read each file once, now:
- **Changes**: paste each file's part above `#### Evidence`, in task order. Add any
  answers you gave that it doesn't already list to its Product calls line.
- **Evidence**: for the 2–3 items you picked (step 3), take the caption from that
  task's `#### Evidence` lines. A `<name>.png` caption goes into the embed
  `![<caption>](<its pr-evidence URL>)`; an excerpt keeps its code block.
- **Missing file** (e.g. the scratchpad was cleared): write that task's section
  and captions from its summary block.

You write only the intro, Check it, Before merging and Follow-ups:

```
<2–4 sentences: what this PR does for Mark, in product terms. "Stacked on #N." if stacked>

## Changes
<the tasks' sections: ### <task title>, 1–3 bullets, Product calls / Technical calls lines>

## Evidence
<2–3 items max: embedded screenshots with a one-line caption, or a short output excerpt in a code block>

## Check it
<where to look in the app to see each change; tests/lint/UI checks run and results>
GitHub checks: <running | green | red: <check> | none ran: no workflow on this branch or its base>
<"Reviewed by hand: <why>" for each task whose Review line says manual fallback, or omit>

## Before merging
<migrations (flag any that change existing data), Pi deploy, env changes — or "Nothing">

## Follow-ups
<tasks filed, review findings left open, remaining work from `remaining:` markers — or omit>
```

End it with the PR attribution line from your current instructions.

## 4. Finish

Stop when every lane has finished, every PR's checks have settled (see Checks), and
nothing workable is left in the work set: every task is waiting in a PR, blocked, or
waiting on a blocked dependency. Check every slot is clean and detached. Consider
whether the run surfaced workflow feedback (see Improve the workflow) and add it to
the batch. Then flush the filing batch (Filing tasks) and report:

```
## Conductor run — <arguments or "whole backlog">
PRs: <#N title (stacked on #M) — tasks: …> per line, or "none"
Not green: <#N: failing check and why, run URL; or checks still running, or none ran> per line, or "none"
Shared lanes: <groups in one lane and why (migrations / overlap on <area>)> per line, or "none"
Completed (merged since last run): <tasks — or "none">
Cancelled (PR closed unmerged): <tasks; migrations left live — or "none">
Blocked: <task — reason> per line, or "none"
Waiting: <task — needs <blocked task>> per line, or "none"
Filed: <new tasks from review comments, follow-ups and workflow feedback — or "none">
Manual steps: <Pi deploy, migrations to know about — or "none">
```

If the run stopped early (a usage limit or wrap-up, an error you couldn't route
around), say where each lane stopped and what each wrapped-up task has left. After
a wrap-up, stop once every running agent has returned and its PR step is done, and
flush the batch before reporting. The markers already let the next run resume.
