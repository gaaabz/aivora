# Migration to Electron — a reset with a single view

This document defines how Aivora is born: **a reset, not a port**. A single view —`chat`— that is a
faithful copy of t3code's, running on Electron and connected to the harness described in
`HARNESS-CONTRACT.md`.

Nothing is imported from the previous app. That app stays as a readable reference
implementation, never as a dependency.

## Reference

| Fact | Value |
|---|---|
| Local clone | `<t3code>` (read-only) |
| License | **MIT** — it is copied keeping the notice in `LICENSE-t3code.md` and a note in the README |
| Chat surface | `apps/web/src/components/chat/` — **298 files, 70,918 lines** (without tests) |
| Primitives | `apps/web/src/components/ui/` — 62 files |
| Tokens | `apps/web/src/index.css` — 2,735 lines |

## What "copy" means

The chat view **is not 298 files**: it is 298 files plus 17 roots of their app (`lib` 133 imports,
`state` 58, `i18n` 45, `hooks` 33, and its own stores). Copying it whole drags along half an application of
another product, with its multi-environment, its i18n and its RPC layer.

That is why the copy is defined in three levels, measured.

**Why not IPC:** t3code's chat does not go through IPC. Its renderer does `fetch` (80 calls) against
`apps/desktop/backend` on `127.0.0.1`, with a bearer token (`DesktopLocalEnvironmentAuth`); IPC is left for
window, permissions, preview and settings. Copying that structure is what makes it possible to copy its state
layer too instead of rewriting it (H-021).
| Level | What | Volume | Rule |
|---|---|---|---|
| **A — literal copy** | 45 of the 166 `.tsx` of the chat without `state`/`rpc`/`i18n` + the 62 primitives + the `lib` helpers that only format | ~107 files | They are copied **byte by byte**, including their classes. They are not "improved" |
| **B — copy and rewiring** | timeline, user message row, work log, composer and its send, model/effort picker, attachments, **plus its state layer (`state/`, 88 files) and the client that does `fetch` to the backend** | ~113 files | The markup and the client are copied; the data contract is rewired to **our** backend, and its `i18n` and its multi-environment are removed |
| **C — rewrite** | its stores tied to the environment (`rightPanelStore`, `uiStateStore`), router, i18n, the concept of multiple workspace/project | — | They are not copied. We do not have that product |

**Fidelity rule:** in A and B t3code's class string is kept without reinterpreting it, and the
`index.css` tokens are copied (subset: color, type, radii, geometry) so that the result is
the same, not a lookalike. Every deviation is recorded in `docs/DECISIONS.md`.

## Stack

Electron + Vite + React 19 + strict TypeScript + Tailwind 4 + shadcn/base-mira on Base UI + `cva` +
`cn` + `lucide-react` + `shiki`. **No router**: one view does not need a router. **No i18n in the first
cut**: the texts are inline in Spanish, and they are extracted when a second view exists.

## Topology — t3code's

t3code is Electron and does **not** pass the chat through IPC: the renderer talks over HTTP to a backend process.
We copy that model instead of inventing one (H-021).

| Process | Responsibility |
|---|---|
| **main** | Window, life cycle, keychain, updater, permission dialogs. Supervises the backend. |
| **preload** | Explicit bridge for the desktop matters; closed list of channels |
| **renderer** | The chat view: React + the state layer copied from t3code. No `fs`, no processes, no secrets |
| **backend** | Owner of the SQLite store, of the harness (capabilities, permissions, audit, limits) and of the ACP client. Listens on `127.0.0.1` with a bearer per launch and an `Origin` check |
| **agent** (child, external) | The LLM's CLI speaking ACP, launched by the backend |

Rules of the channel, not negotiable: bind to loopback only, a new bearer per launch that never touches the
disk in clear text, `Origin` validated, and no endpoint that accepts a path outside the granted scope.

## Local data

The records live in `aivora.db`, a SQLite database inside the data folder (`node:sqlite`). Only the
backend opens it, in `apps/backend/src/database.ts`.

| Table | What it stores |
|---|---|
| `records` | One JSON record per key: clients, lotes, tasks, publications, routines, the state of each chat, the library and brand of each client, transcripts and memory settings. The key is the path of the file that stored it before |
| `history` | The visible history of the chats, with one row per turn and per message. Only what changed is written, so it is not trimmed |

- **Version:** `PRAGMA user_version`. A database of a newer version or a damaged one is refused without touching it, and the
  backend does not start.
- **First launch:** the previous JSON files are imported in a single transaction. If it is cut, nothing is left and the
  next launch repeats it. The originals are not changed and are no longer read afterwards. Deleting a chat or a video
  does delete its original.
- **Backup:** with Aivora closed, `aivora.db` is enough. If the app died suddenly, `aivora.db-wal` must be
  copied too.
- **Still files:** images, videos, attachments, the source of each design (`*.source.json`), encrypted keys and
  accesses, `providers-settings.json`, caches and marks of what is installed. Engram has its own database.

## Slices

Each slice closes with observable criteria and its checks. None moves forward without the previous one green.

### M1 · Foundation (2–3 days)
Electron+Vite+React+TS repo, one window, `contextIsolation` on and `nodeIntegration` off, **backend process
with bearer + bind to loopback**, t3code's tokens copied, Tailwind 4 configured, `pnpm check` (lint +
types + tests) running.
**Accepts:** `pnpm dev` opens the window; an authenticated `fetch` against the backend returns `pong`; the
same `fetch` without bearer or with a foreign `Origin` returns 401; the renderer has no access to `require` or
`fs`; the backend dies if main dies.

### M2 · Primitives (1 day)
Copy of `components/ui` (62), `lib/utils` (`cn` + `extendTailwindMerge`), `LICENSE-t3code.md`.
**Accepts:** a sample page renders button/input/select/dialog/tabs and `pnpm check` passes; zero
files modified with respect to the original (empty diff except for the license notice).

### M3 · Static chat (3–4 days)
Copy of level A and of the timeline skeleton, fed by a frozen **fixture** of ACP events.
No agent, no host.
**Accepts:** the fixture is drawn as in t3code (side-by-side comparison in full screen: user
rows, work log, tool calls, assistant messages, composer with picker); no component imports
`state`/`rpc`/`i18n`.

### M4 · Live ACP (4–6 days)
ACP adapter **in the backend**, spawn of the agent as a child, event stream **persisted verbatim** and
served over HTTP to the renderer. The renderer stops using the fixture.
**Accepts:** a prompt is written and the agent's answer is seen streaming; killing the agent leaves the
session in the `failed` state with the reason; closing and reopening the window rebuilds the session from the
store; the stream can be read with `curl` with the bearer, without opening the UI.

### M5 · Minimal harness (4–5 days)
In the backend: capability registry with **one** skill and **one** tool, manifest verification,
permission check, append-only audit log and kill switch. The renderer only shows consents
and results, it never decides a permission.
**Accepts:** installing the skill requires consent and is audited; a tool without a declared permission is
refused with a readable error; the kill switch cuts a session in progress; the audit records a digest and not
arguments.

### M6 · Parity and polish (2–3 days)
Visual pass against t3code on the same screen, recorded deltas, empty/error/loading states.
**Accepts:** list of conscious deltas with their reason; no unexplained visual difference.

**Total: 15–21 days of work for one person**, dominated by M4 and M5, not by the copy.

## Out of scope (explicit)

Calendar, clients, planning, proposals, marketplace, deliveries, media/video, embedded webview,
multi-environment, i18n, cloud and everything the harness does not guarantee yet. When a second view exists,
this document is replaced by the plan of that view.

## Risks

1. **Gravity of the 71k lines.** The temptation of "while we are at it, let us also copy…" is the main
   risk. Level C exists to cut that off: if a file imports `state`, `rpc` or `i18n`, it is not
   copied.
2. **Invisible dependencies of the primitives.** The 62 of `components/ui` bring `closing-positioner`,
   `dialog-styles`, `input-group` and others that behave differently without their tokens. The
   `index.css` subset is copied in M1, before M2.
3. **License.** MIT allows the copy; the notice must be kept and stated in the README. Without that, the
   reset is born with a legal debt.
4. **Chat is the hardest view of t3code.** Choosing it as the starting point maximizes the fidelity
   sought and also the surface: that is why M3 uses a fixture before touching ACP.

## Definition of done

One Electron window, one view, that talks to a real agent over ACP, draws what the agent produced
without reinterpreting it, persists it, audits it and can cut it — and that a stranger cannot tell apart from
t3code by looking at the screen.
