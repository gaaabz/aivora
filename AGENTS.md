# AGENTS.md

The standing working agreements for agents in this repository, so they are not re-asked per session.

## Working rules

The owner's wording:

> vamos a establecer reglas para trabajar en este repo.
> 1. Cada issue se trabaja en un worktree usando gentle-ai, sin sobre-ingenieria
> 2. La sesión llamada tech-lead es la que despacha los worktrees, le asigna la tarea y no toca una linea de código
>
> Cada vez que se mergee un PR, esta sesion debe hacer git pull para siempre estar actualizada

And later:

> Vamos a trabajar como una factoria de software, unicamente los PRs que presenten algun peligro debere revisarlo yo, de caso contrario, el TL lo mergea automaticamente y pasa a la siguiente tarea. Además, debemos tener una sección de aprendizaje para dejar de cometer los mismos errores.

And after the first dispatch:

> porque estas corriendo el issue 3 aca? debiste crear un worktree y un thread para que se trabaje ahí

("esta sesión" = the `tech-lead` session.)

And later, about finished threads:

> Todos los threads que se mergean debes darles settle

And about branches (2026-12-25, dictated; it replaces the earlier "PR hacia main"):

> vamos a trabajar aquí en local, vamos a trabajar sobre la rama dev. Todo lo nuevo va a irse a dev, y de dev hacemos
> el [merge] hacia main, y en main ya se hace el [release].

And earlier: "cada issue debe ir con su rama".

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

- Windows checkouts use CRLF (`core.autocrlf=true`); `.gitattributes` pins LF. Never disable the biome
  formatter to get lint green.
- shadcn `new-york-v4` registry primitives import `cn` from a package named `"cn"`; after every
  `shadcn add`, rewrite it to `@/lib/utils` and do not keep the `cn` package. AI Elements
  (`registry.ai-sdk.dev`) already import `@/lib/utils`.
- Writers cannot run `rm`/destructive deletes (guard hook); the TL deletes with `git rm` and the writer
  continues.
- On Windows, tests in apps/backend (agent-adapter, director, parent-death, process-liveness,
  session-control, shutdown, skill-registry), apps/desktop (browser-host, terminate) and scripts
  (agent-resolution, liveness) fail on `main` too (POSIX signals, PATH, process table). They are not
  regressions; verify against `main` before blaming a change.
- The Claude Design MCP is not reachable from this harness; the owner exports the design to
  `docs/aivora-design`.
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
- The repo has no CI checks, so "checks pass" means the TL runs `pnpm lint`, `pnpm typecheck` and the tests of
  the touched app in the PR's worktree before merging (and compares failures against `dev`); an empty check rollup
  is not a pass.
- A thread cancelled between commit and push leaves its work uncommitted in the worktree; the TL resumes the
  same thread (rebasing onto main) instead of launching a new one.
- Read the issue before creating its worktree: issues that need the owner (e.g. #32, the official Gemini
  logo behind a Google login) are not dispatched.
- A PR that waits for owner review blocks its merge, not the dispatch: independent issues keep being
  dispatched in parallel; only issues that share files with an open PR wait for it.
- Issue threads cannot force-push (the guard blocks `git push --force-with-lease`); to bring a PR up to date
  with `dev`, the thread merges `origin/dev` into its branch and pushes normally, never rebases a pushed branch.
- The TL validates every PR combined with the current `dev` before merging (a detached temporary worktree
  `../aivora-worktrees/_tl-verify` from `origin/dev` with the PR branch merged in, then lint, typecheck and app
  tests), because parallel lote issues share `lote-panel.tsx`; `git reset --hard` in the main checkout is blocked
  by the guard, so the scratch worktree is the only route.
- UI that T3 Code already has is replicated from its source, with its structure and measures; never approximate it by eye (#283).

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

> No copies NADA de [la app anterior]: es referencia de lectura, nunca dependencia.

## Not granted

Every other path outside this repository root still needs an explicit per-target grant that names the
absolute path, per session. Two consequences: the OS temp directory is fine for scratch but never for
candidate source, and the private-material hard line holds — never read, print, copy, transmit or commit
secrets, `.env` files, keys or credential files.

## Repository conventions

- `odd/BUILD.md` — one branch per milestone, `--no-ff` merge, a milestone finished only with observed
  criteria + green check + assessed range.
- `odd/tasks/*.md` — specs S#, tasks T#, log L#, English prose, verbatim quotes kept in their original
  language.
- `apps/web/src/components/` — vendored copies: excluded from biome, never edited. `apps/web/src/chat/` —
  authored code.
- `apps/backend`, `apps/desktop`, `packages/contracts` — the rest of the layout.
- `docs/` — read-only inputs of the owner; this work never rewrites them.

When in doubt about scope, ask: the owner decides product and delivery, agents decide implementation inside
the granted surfaces.
