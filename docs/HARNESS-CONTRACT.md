# Harness contract

Normative. A capability that cannot satisfy this document does not run in Aivora. Every clause is a
requirement, not a guideline; where a clause is not yet implemented the implementation is the work, not
the clause.

**Identity of the product.** The harness routes; the LLM owns what it produces. The harness supplies
capabilities, context, permissions, transport and audit. It never presents generated content as its own
work product and never silently substitutes for the agent.

---

## 1. Capability

A **capability** is one installable unit the user adds to their device. Four kinds:

| Kind | What it is | Runtime |
|---|---|---|
| `skill` | Markdown instructions an agent loads into its context | none (data) |
| `tool` | A callable the agent invokes | `node`, `binary`, `http` |
| `hook` | A handler on a harness event (session start, tool call, turn end) | `node`, `binary` |
| `mcp` | A Model Context Protocol server | `stdio`, `http` |

### 1.1 Manifest

Every capability ships exactly one manifest. Required fields:

| Field | Type | Rule |
|---|---|---|
| `id` | string | reverse-DNS, globally unique, immutable once published |
| `version` | semver | immutable per published version; no republishing a version |
| `kind` | enum | one of the four above |
| `runtime` | enum | matches the kind; `mcp` adds `stdio` or `http` |
| `entrypoint` | string | relative path or URL, never absolute |
| `permissions` | object | see 1.2; absent means **no** permissions, never "all" |
| `integrity` | object | `sha256` of the artifact plus `publisher` public key id |
| `minHarnessVersion` | semver | the harness refuses older versions rather than half-running it |
| `platforms` | object | per-platform artifact + integrity; a platform with no artifact is unsupported, not "unspecified" |
| `updates` | object | `channel` (`stable`/`beta`/`pinned`) and the feed id; `pinned` never updates |

### 1.2 Permissions

Declared, enumerated, and shown to the user before install:

- `fs.read` / `fs.write`: explicit paths or globs inside a scope the user picks; `**` is rejected.
- `net.hosts`: explicit hostnames; no wildcard TLDs.
- `process.spawn`: whether the capability may start other processes.
- `secrets`: the **names** of handles it may request, never the values (see §6).
- `ui`: whether it may open a surface (panel, webview, notification).
- `agent.context`: whether it may contribute text to an agent context, and how many bytes.

A capability that needs more later requires a new version with new permissions and a fresh consent.

### 1.3 Lifecycle

`discovered → verified → installed → enabled → running → failed → disabled → uninstalled`

- Every transition appends an audit record (§7) with the actor (`user` or `harness`) and the reason.
- `verified` requires signature + `sha256` to match. Unverified artifacts never reach `installed`.
- `enabled` requires an explicit user action for each capability, per device. Installing dozens of
  capabilities at once must not yield dozens of silent enables.
- `failed` keeps the previous known-good version installed for rollback.

---

## 2. Agent transport

**ACP is the only agent boundary.** An agent is an external process speaking the Agent Client Protocol;
the harness is its client.

- Session lifecycle the harness must implement and persist: initialize, session/new, prompt, the
  update event stream, cancel, close.
- The harness **does not interpret** agent output to decide what it means. It persists the event stream
  verbatim and renders it. Summaries, rewrites or "improvements" of the agent's events are forbidden.
- Provider-specific behaviour lives in an adapter (a driver), never in the session layer. A new provider
  is a new adapter; it is not a new feature in the harness.
- A session that cannot be resumed is a broken session: the event stream must be enough to rebuild what
  the user saw.

## 3. Context

What an agent may see is granted per session, not globally.

- `workspace`: the roots the user granted, nothing above them.
- `files`: read/write grants are separate; write implies a diff the user can review.
- `tools`: the capability tools enabled for that session.
- Content from the outside (webview pages, files, tool results, pasted text) is **labelled untrusted**
  and never promoted to instructions.

## 4. Managed suites

A **suite** is a group of capabilities shipped and updated together, with pinned versions.

- Each suite version pins every artifact by `sha256` and declares its update channel.
- Updates are staged and verified, then **require the user's consent**; nothing updates silently.
- Rollback to the previous verified version is always available.
- HyperFrames is suite `video` (first suite). The harness covers its updates; it does not reimplement
  video editing.

## 5. Webview host

The embedded browser is a first-class surface, not an iframe shortcut.

- Profiles are isolated per scope, with their own storage and cookie jar.
- Each profile declares a credential boundary; a page never sees a credential the scope did not grant.
- The harness records navigation (url, time, profile) and **never injects content or scripts** into a
  page it did not author.
- Automation of a third-party site runs through the same profile and consent as manual use.

## 6. Secrets

- Secrets live in the OS keychain. The harness stores handles only.
- A capability receives a handle; resolving it is a harness call, audited, scoped to that capability.
- Secrets never appear in logs, prompts, audit records or persisted events. Redaction is applied before
  persistence, not after.

## 7. Audit

Append-only, local, queryable. Minimum records:

| Event | Fields |
|---|---|
| capability.transition | id, version, from, to, actor, reason, timestamp |
| capability.consent | id, version, permissions granted, actor, timestamp |
| session.start / session.end | agent id, adapter, session id, grants, outcome |
| tool.call | capability id, tool name, arguments digest (never the arguments), duration, result status |
| webview.navigate | profile, url, timestamp |
| secret.resolve | capability id, handle name, outcome |

The audit log is the harness's proof of what happened. It is never truncated by the app; rotation is a
user action.

## 8. Limits

- Per-session cost and token budget, declared before the session starts, enforced per turn.
- Concurrency cap per capability and per agent adapter.
- Per-capability sandbox: process, filesystem and network scoped to its declared permissions.
- One kill switch per capability, per session and global.

## 9. Portability

No capability assumes a platform. Artifacts are declared per platform in the manifest; the harness
refuses to install a capability whose platform table lacks the current one, and says so plainly instead
of failing at spawn time.

---

## Non-goals

- Owning or running the models. The user brings their own subscription or local runtime.
- Reimplementing media pipelines that a managed suite provides.
- Hosting user data. There is no account and no cloud database.
- Being a marketplace company: a registry can exist, but a capability the user verified locally is
  sufficient to run it.
