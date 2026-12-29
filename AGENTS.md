# AGENTS.md

The standing working agreements for agents in this repository, so they are not re-asked per session.

## Working rules

The owner's wording (every quote of the owner in this file is translated from Spanish):

> let's establish rules for working in this repo.
> 1. Each issue is worked on in a worktree using gentle-ai, without over-engineering
> 2. The session called tech-lead is the one that dispatches the worktrees, assigns the task and does not touch a line of code
>
> Every time a PR is merged, this session must do git pull so that it is always up to date

And later:

> We are going to work like a software factory, I should review only the PRs that present some danger, otherwise, the TL merges it automatically and moves on to the next task. Also, we must have a learning section to stop making the same mistakes.

And after the first dispatch:

> why are you running issue 3 here? you should have created a worktree and a thread for it to be worked on there

("this session" = the `tech-lead` session.)

And later, about finished threads:

> All the threads that get merged, you must settle them

And about branches (2026-12-25, dictated; it replaces the earlier "PR towards main"):

> we are going to work here locally, we are going to work on the dev branch. Everything new is going to go to dev, and from dev we do
> the [merge] towards main, and on main the [release] is done.

And earlier: "each issue must go with its branch".

And about the language (2026-12-29):

> all the documentation, code, repo, etc. Must be in English

- Docs, code, commits, branches, issues, pull requests and releases are in English. The text the app shows to its
  users and the instructions given to its agents are the product: their language is a separate decision.
- One GitHub issue = one branch `feat/<issue>-<slug>` (or `fix/`, `docs/`, `chore/`), created from `dev` in
  its own git worktree under `../aivora-worktrees/<issue>-<slug>`; one PR per issue into `dev`
  (`gh pr create --base dev`).
- `main` only receives merges from `dev`, when the owner asks for a release. A release published on `main` is
  what builds the installer. GitHub closes issues on its own only from `main`, so the TL closes each one when its
  PR reaches `dev`.
- The work inside a worktree is done with gentle-ai (ODD workflow), scoped to the issue, no
  over-engineering: only what the issue's acceptance criteria ask.
- The `tech-lead` session creates the worktrees, assigns each one its issue, and reviews and merges the
  flow; it never edits code.
- For each issue the TL creates the worktree itself with
  `git worktree add -b <branch> ../aivora-worktrees/<issue>-<slug> dev` and launches a new T3 Code thread
  bound to that existing worktree (T3 Code's own worktree strategy creates checkouts in
  another folder, which is not where this repo keeps them). Implementation, commit, push and PR
  happen inside that thread; the TL never runs issue implementation (writers/subagents) in its own session.
- After merging a PR, the TL settles the implementation thread of that issue in T3 Code (this also releases
  its worktree directory), then removes the worktree and pulls `dev`.
- After every PR merge into `dev`, the `tech-lead` session runs `git pull` on `dev` in the main checkout,
  so it always dispatches from the latest `dev` and new worktrees branch from that updated `dev`.
- Software factory: the tech-lead (TL) merges a PR itself once its checks pass, then pulls `dev` and
  dispatches the next issue.
- Only PRs that present a danger wait for the owner's review. A PR is dangerous when it touches any of:
  (1) data or irreversible effects (migrations, stored-data rewrites/deletes, format changes);
  (2) security (auth, permissions, credentials, secrets, sandbox, Electron preload/IPC boundary);
  (3) contracts others consume (`packages/contracts`, bridge channels, public CLI flags/config formats);
  (4) concurrency;
  (5) delivery or environment (dependencies, lockfile, CI, build/release scripts, installers);
  (6) a change no test would catch.
  The PR description states `Risk: none` or `Risk: item N (reason)`; any item means owner review, and no
  label is required.

## Learnings

Every mistake that cost a retry is recorded here once, as a short rule, so it is not repeated. Agents read
this section before starting an issue; the TL appends new entries in the PR that fixes the mistake.
Issue numbers here belong to the repository used before this one was public.

- Windows checkouts use CRLF (`core.autocrlf=true`); `.gitattributes` pins LF. Never disable the biome
  formatter to get lint green.
- shadcn `new-york-v4` registry primitives import `cn` from a package named `"cn"`; after every
  `shadcn add`, rewrite it to `@/lib/utils` and do not keep the `cn` package. AI Elements
  (`registry.ai-sdk.dev`) already import `@/lib/utils`.
- Writers cannot run `rm`/destructive deletes (guard hook); the TL deletes with `git rm` and the writer
  continues.
- The complete suite passes on Linux and Windows, so a failing test is a regression until proven otherwise. On
  Ubuntu 24.04 the Electron tests need `xvfb-run` and `kernel.apparmor_restrict_unprivileged_userns=0`.
- The Claude Design MCP is not reachable from this harness; the owner exports the design to
  `docs/aivora-design`, which is local material and is never uploaded.
- Every task must carry a `## Allowed edit surfaces` list of repository paths, one per line, or the
  writer launch is rejected.
- Issue work never runs as a subagent of the TL session; it runs in its own thread + worktree (owner
  correction on #3).
- Worktrees live in `../aivora-worktrees/`; the TL creates them and binds the thread to the existing
  worktree instead of letting T3 Code create one (owner correction).
- A finished but unsettled thread keeps its worktree directory locked on Windows (`Permission denied` /
  `Device or resource busy` on removal); settle the thread first, then remove the worktree.
- Issue threads stop every process they started and leave the worktree when they finish.
- Provider logos must not load from a CDN at runtime (Electron may be offline); bundle assets under
  `apps/web/src/assets` (#22).
- `.github/workflows/checks.yml` runs one job, `All checks`: lint, types and every test on Linux for a PR into `dev`,
  and every test on Windows for a PR into `main`. "Checks pass" means that job is green. An empty check list is correct
  only when the PR changes nothing but the root Markdown and license files, `docs/` or `.github/assets/`. A draft runs
  nothing until it is ready for review.
- Machine time is expensive. Push once, when `pnpm lint` and `pnpm typecheck` pass on the computer, and never push to a
  PR only to see what happens (#42 of this repository).
- A thread cancelled between commit and push leaves its work uncommitted in the worktree; the TL resumes the
  same thread (rebasing onto `dev`) instead of launching a new one.
- Read the issue before creating its worktree: issues that need the owner (e.g. #32, the official Gemini
  logo behind a Google login) are not dispatched.
- A PR that waits for owner review blocks its merge, not the dispatch: independent issues keep being
  dispatched in parallel; only issues that share files with an open PR wait for it.
- Issue threads cannot force-push (the guard blocks `git push --force-with-lease`); to bring a PR up to date
  with `dev`, the thread merges `origin/dev` into its branch and pushes normally, never rebases a pushed branch.
- The checks of a PR run on its merge with `dev` as it was at the last push. If `dev` moved after that, the thread
  merges `origin/dev` into its branch and pushes, so that they run on the current combination before the TL merges:
  parallel lote issues share `lote-panel.tsx`.
- UI that T3 Code already has is replicated from its source, with its structure and measures; never approximate it by eye (#283).
- Tests match a file name, never a fragment of a full temporary path: the random folder name can contain it (#12).
- Workflows install through `.github/actions/setup`, which caches the downloads and retries only a network failure.
  Only a push to `dev` or `main` that changes the lockfile or the setup writes that cache, and a release installs
  without it (#31).
- Before fixing a flaky test, check that the failed run already had the latest `dev`: the fix may be there (#31).
- No PR uses a Mac machine or builds an installer. Both installers are built by a published release or by hand, and the
  other checks of macOS only by hand (#42 of this repository).
- While a `dev` to `main` PR is open, GitHub stacks the PRs into `dev` with it: `gh pr merge` refuses, and merging the
  lower one moves the others to `main` and rewrites their branches. Before merging a release PR, the TL dissolves the
  stack with `POST /repos/{owner}/{repo}/stacks/{number}/unstack`.

## Reference repositories

### The local clone of t3code

Granted **read-only, for the whole tree, standing, no per-session ask.** That authorizes listing, grepping,
reading any file, and running per-file `cmp` against it.

It does not authorize writing or modifying anything there, installing its dependencies, or copying files
into this repository except under the milestone's documented copy rules: byte-identical, `cmp`-proven, the
`LICENSE-t3code.md` notice preserved, and every deviation reported rather than adapted.

t3code is MIT; its licence notice must stay.

### The previous app

Readable reference, never a dependency: nothing is ever copied from it. The owner's wording:

> Do not copy ANYTHING from [the previous app]: it is a reading reference, never a dependency.

## Not granted

Every other path outside this repository root still needs an explicit per-target grant that names the
absolute path, per session. Two consequences: the OS temp directory is fine for scratch but never for
candidate source, and the private-material hard line holds — never read, print, copy, transmit or commit
secrets, `.env` files, keys or credential files.

## Repository conventions

- `odd/` and `docs/aivora-design` — local working material, listed in `.gitignore` and never uploaded.
- `apps/web/src/components/` — vendored copies: excluded from biome, never edited. `apps/web/src/chat/` —
  authored code.
- `apps/backend`, `apps/desktop`, `packages/contracts` — the rest of the layout.
- `docs/` — read-only inputs of the owner; this work never rewrites them.

When in doubt about scope, ask: the owner decides product and delivery, agents decide implementation inside
the granted surfaces.
