# Decisions

Decisions carried from the previous app (its own `docs/DECISIONS.md`, 123 entries)
plus the ones taken in this project. Carried decisions keep their original id as provenance; the code
does not travel, the judgement does.

Format: **id · decision** — rule, then the reason, then where it came from.

---

## Inherited (structural, paid for once already)

**H-001 · Local-first, one local user, no accounts, no cloud database.** The store is local; the only
server code is what a third-party API forces (a stateless token exchange). *Reason:* an agency tool with
a login is a SaaS with extra steps, and every cloud table is a breach surface for client data.
*From:* D-110, D-115, D-116.

**H-002 · The desktop is the host; the host process is TypeScript, not Rust.** The shell starts a local
host that owns the store and the tools. *Reason:* the domain is already TS; a second language in the
trust boundary bought nothing but a build problem. *From:* D-105.

**H-003 · AI runs through official agent CLIs with the user's own subscription.** The harness never
holds model credentials. *Reason:* the user pays their provider directly; a proxy key is a liability and
a billing dispute. *From:* D-010, D-013.

**H-004 · The agent harness is open: the user's configuration, every built-in tool, native subagents.**
*From:* D-106. This is the pivot the whole project exists for.

**H-005 · ACP is the agent boundary, with provider adapters beside it.** *From:* D-121. Now normative in
`HARNESS-CONTRACT.md` §2.

**H-006 · Skills are owned files served to the agent, not prompt text assembled by the app.**
*From:* D-055.

**H-007 · External agents reach the harness through a local MCP bridge.** Inbound capabilities use the
same manifest and permission model as outbound ones. *From:* D-103, D-120.

**H-008 · Managed suites are pinned by version and sha256, and their browser is managed too.** *From:*
D-098, D-101. Now generalized in §4: HyperFrames is one suite, not a special case.

**H-009 · Installation is consented, not automatic.** The app never installs a heavy dependency the user
did not ask for; missing dependencies are surfaced with a clear path, not silently fetched.
*Reason:* the previous app contradicted itself here (D-044 said "never by the app", D-048 said "the app
installs its own video tools") and the contradiction shipped. This project resolves it toward consent.
*From:* D-044 vs D-048, resolved.

**H-010 · A managed browser profile per scope, driven over CDP.** *From:* D-118, D-119. Now the embedded
webview is first-class (§5) rather than a per-client workaround.

**H-011 · Secrets live in the OS keychain; the agent never holds a cloud credential.** *From:* D-111,
D-013. Now §6.

**H-012 · The work log names every tool call, and subagents are visible.** Provenance is a product
feature, not a debugging aid. *From:* D-082, D-084.

**H-013 · Untrusted content never becomes instructions.** Webview pages, files and tool results are
labelled and quoted, never executed as direction. *From:* D-088, D-106.

**H-014 · Desktop-only product; the window draws its own title bar.** *From:* D-092, D-095.

**H-015 · The UI kit is shadcn/ui on Base UI, and a `components/ui` export is never restyled.**
*Reason:* the previous app spent weeks re-deriving this and a mechanical rule was the only thing that
held. *From:* D-020, plus the t3code alignment work.

---

## Taken here

**H-016 · Greenfield, with decisions carried and code not.** *Reason:* the old code base is shaped by a
content studio that is no longer the product; the judgement it encodes is not shaped by that and would
be expensive to relearn. *Consequence:* the previous app is a reference implementation, readable, never
imported.

**H-017 · Electron, not Tauri.** *Reason:* the product is a harness plus an embedded browser, so
Chromium is part of the product rather than a system dependency; the render path for managed suites is
the one we ship; and the previous shell's worst class of defect was per-platform artifact drift
(Windows-only downloads, WebKitGTK missing on Linux). *Cost accepted:* ~120 MB installer, Chromium
memory per window.

**H-018 · The contract precedes the code.** No UI, no shell and no store work starts before
`docs/HARNESS-CONTRACT.md` is accepted. *Reason:* a harness without a contract is a launcher.

**H-019 · The first vertical is an ACP agent session.** It exercises §2, §3, §7 and §8 with no media
dependency, and it is the shortest path to a harness that does something real.

**H-020 · A capability is the unit of everything.** Skills, tools, hooks and MCP servers share one
manifest, one permission model, one lifecycle and one audit trail. *Reason:* four half-models is how the
previous app ended up with skills in one place, MCP in another and secrets in a third.

**H-021 · We work like t3code: separate backend + HTTP with bearer; IPC only for desktop matters.**
The renderer talks to a backend process by `fetch` against `127.0.0.1`, with a bearer per launch and
`Origin` validation; only window, keychain, updater, permission dialogs and webview go through IPC.
*Reason:* it is t3code's real model (`apps/desktop/backend` + `DesktopLocalEnvironmentAuth`) and it
makes it possible to copy its state layer and its client instead of rewriting them; the harness lives in the
backend, so the renderer still has no `fs`, processes or secrets. *Cost accepted:* a loopback port is a local
attack surface and requires a token, a bind to loopback and an `Origin` check.
