import type {
  ApprovalRequestItem,
  InteractionMode,
  ProposedPlanItem,
  RuntimeMode,
  TurnItem,
  UserInputRequestItem,
} from "@aivora/contracts"
import { parseProviderEvent } from "@aivora/contracts"
import type { PermissionResult, PermissionUpdate } from "@anthropic-ai/claude-agent-sdk"
import { describe, expect, it } from "vitest"
import type { ProviderEventBody } from "../src/providers/adapter.ts"
import {
  approvalRequestKind,
  ClaudePermissions,
  claudePermissionMode,
} from "../src/providers/claude/claude-permissions.ts"
import {
  ClaudeResumeDialog,
  RESUME_COMPACT_ANSWER,
  RESUME_KEEP_ANSWER,
  resumeQuestionText,
} from "../src/providers/claude/claude-resume-dialog.ts"
import { RequestBroker } from "../src/providers/request-broker.ts"

function setup(runtimeMode: RuntimeMode, interactionMode: InteractionMode = "default") {
  const emitted: ProviderEventBody[] = []
  const broker = new RequestBroker()
  let ordinal = 0
  const context = {
    threadId: "t1",
    provider: "claude" as const,
    broker,
    emit: (body: ProviderEventBody) => emitted.push(body),
    itemBase: (id: string) => {
      ordinal += 1
      const at = "2026-01-01T00:00:00.000Z"
      return { id, runId: "r1", ordinal, startedAt: at, updatedAt: at, completedAt: null }
    },
    policy: () => ({ runtimeMode, interactionMode }),
  }
  const permissions = new ClaudePermissions(context)
  return { broker, emitted, permissions }
}

let counter = 0

function call(
  permissions: ClaudePermissions,
  toolName: string,
  input: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  counter += 1
  const controller = new AbortController()
  const result = permissions.canUseTool(toolName, input, {
    signal: controller.signal,
    toolUseID: `tool-${counter}`,
    requestId: `req-${counter}`,
    ...extra,
  }) as Promise<PermissionResult>
  return { result, controller, requestId: `req-${counter}` }
}

function items(emitted: readonly ProviderEventBody[]): TurnItem[] {
  return emitted.flatMap((body) => (body.type === "item.upserted" ? [body.item] : []))
}

function approvals(emitted: readonly ProviderEventBody[]): ApprovalRequestItem[] {
  return items(emitted).filter((item) => item.type === "approval_request")
}

async function pending(promise: Promise<unknown>): Promise<boolean> {
  const marker = Symbol("pending")
  const winner = await Promise.race([promise, new Promise((r) => setTimeout(() => r(marker), 20))])
  return winner === marker
}

function allValid(emitted: readonly ProviderEventBody[]): void {
  for (const body of emitted) expect(parseProviderEvent({ ...body, seq: 1 }).kind).toBe("event")
}

describe("claude permission mode table", () => {
  it.each([
    ["approval-required", "default", "default", false],
    ["auto-accept-edits", "default", "acceptEdits", false],
    ["auto", "default", "auto", false],
    ["full-access", "default", "bypassPermissions", true],
    ["full-access", "plan", "plan", false],
    ["approval-required", "plan", "plan", false],
  ] as const)("%s + %s → %s", (runtimeMode, interactionMode, mode, dangerous) => {
    const compiled = claudePermissionMode({ runtimeMode, interactionMode })
    expect(compiled.mode).toBe(mode)
    expect(compiled.allowDangerouslySkipPermissions).toBe(dangerous)
    expect(compiled.notice).toBeUndefined()
  })

  it("full-access disables approvals; the other modes keep them", () => {
    expect(
      claudePermissionMode({ runtimeMode: "full-access", interactionMode: "default" }).approvals,
    ).toBe(false)
    expect(
      claudePermissionMode({ runtimeMode: "auto", interactionMode: "default" }).approvals,
    ).toBe(true)
  })

  it("falls back from bypass to auto, then to default, with a warning notice", () => {
    const policy = { runtimeMode: "full-access", interactionMode: "default" } as const
    const auto = claudePermissionMode(policy, { bypass: false, auto: true })
    expect(auto).toMatchObject({ mode: "auto", allowDangerouslySkipPermissions: false })
    expect(auto.notice).toContain("auto")
    const fallback = claudePermissionMode(policy, { bypass: false, auto: false })
    expect(fallback).toMatchObject({ mode: "default", allowDangerouslySkipPermissions: false })
    expect(fallback.notice).toContain("default")
  })
})

describe("claude approvals (S1, S2)", () => {
  it("approval-required: Bash publishes a waiting approval_request with the literal command and blocks", async () => {
    const { emitted, permissions } = setup("approval-required")
    const { result } = call(permissions, "Bash", { command: "git push --tags" })
    expect(await pending(result)).toBe(true)
    const [item] = approvals(emitted)
    expect(item).toMatchObject({
      status: "waiting",
      requestKind: "command",
      prompt: "git push --tags",
      live: true,
    })
    expect(item?.options.map((option) => [option.decision, option.label])).toEqual([
      ["decline", "Decline"],
      ["accept", "Approve"],
      ["acceptForSession", "Always allow this session"],
      ["cancel", "Cancel"],
    ])
    expect(item?.fullAccessOverride).toBeUndefined()
    allValid(emitted)
  })

  it("accept allows with the original input as a temporary user decision", async () => {
    const { broker, permissions } = setup("approval-required")
    const { result, requestId } = call(permissions, "Bash", { command: "ls" })
    broker.respond(requestId, { decision: "accept" })
    await expect(result).resolves.toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
      decisionClassification: "user_temporary",
    })
  })

  it("decline without text denies with the default message", async () => {
    const { broker, permissions } = setup("approval-required")
    const { result, requestId } = call(permissions, "Bash", { command: "ls" })
    broker.respond(requestId, { decision: "decline" })
    await expect(result).resolves.toEqual({
      behavior: "deny",
      message: "User declined tool execution.",
      decisionClassification: "user_reject",
    })
  })

  it("decline with text forwards the user's words", async () => {
    const { broker, permissions } = setup("approval-required")
    const { result, requestId } = call(permissions, "Bash", { command: "ls" })
    broker.respond(requestId, { decision: "decline", feedback: "use pnpm" })
    await expect(result).resolves.toMatchObject({
      behavior: "deny",
      message: "The user declined this tool call and said:\nuse pnpm",
    })
  })

  it("cancel denies and interrupts the turn", async () => {
    const { broker, permissions } = setup("approval-required")
    const { result, requestId } = call(permissions, "Bash", { command: "ls" })
    broker.respond(requestId, { decision: "cancel" })
    await expect(result).resolves.toEqual({
      behavior: "deny",
      message: "User cancelled tool execution.",
      interrupt: true,
      decisionClassification: "user_reject",
    })
  })

  it("acceptForSession applies session suggestions and does not ask again for the same tool", async () => {
    const { broker, emitted, permissions } = setup("approval-required")
    const session: PermissionUpdate = {
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent: "ls:*" }],
      behavior: "allow",
      destination: "session",
    }
    const local: PermissionUpdate = { ...session, destination: "localSettings" }
    const first = call(permissions, "Bash", { command: "ls" }, { suggestions: [session, local] })
    broker.respond(first.requestId, { decision: "acceptForSession" })
    await expect(first.result).resolves.toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
      updatedPermissions: [session],
      decisionClassification: "user_permanent",
    })
    const second = call(permissions, "Bash", { command: "ls -la" })
    await expect(second.result).resolves.toMatchObject({ behavior: "allow" })
    expect(approvals(emitted).filter((item) => item.status === "waiting")).toHaveLength(1)
  })

  it("acceptForSession without suggestions adds a session rule for the tool", async () => {
    const { broker, permissions } = setup("approval-required")
    const { result, requestId } = call(permissions, "WebFetch", { url: "https://x.dev" })
    broker.respond(requestId, { decision: "acceptForSession" })
    await expect(result).resolves.toMatchObject({
      updatedPermissions: [
        {
          type: "addRules",
          rules: [{ toolName: "WebFetch" }],
          behavior: "allow",
          destination: "session",
        },
      ],
    })
  })

  it("aborting the SDK signal cancels the request", async () => {
    const { broker, permissions } = setup("approval-required")
    const { result, controller, requestId } = call(permissions, "Bash", { command: "ls" })
    controller.abort()
    await expect(result).resolves.toMatchObject({
      behavior: "deny",
      message: "User cancelled tool execution.",
    })
    expect(broker.state(requestId)).toBe("cancelled")
  })

  it("strips control characters from the SDK reason and uses the title when there is no command", async () => {
    const { emitted, permissions } = setup("approval-required")
    call(
      permissions,
      "WebFetch",
      { url: "u" },
      { title: "Fetch u", decisionReason: "needs\u0007 network\u001b" },
    )
    expect(approvals(emitted)[0]).toMatchObject({
      prompt: "Fetch u",
      reason: "needs network",
      requestKind: "permission",
    })
  })

  it.each([
    ["Bash", "command"],
    ["Edit", "file-change"],
    ["Write", "file-change"],
    ["MultiEdit", "file-change"],
    ["NotebookEdit", "file-change"],
    ["Read", "file-read"],
    ["Glob", "file-read"],
    ["Grep", "file-read"],
    ["mcp__github__create_issue", "permission"],
    ["WebFetch", "permission"],
  ] as const)("%s → %s", (tool, kind) => {
    expect(approvalRequestKind(tool)).toBe(kind)
  })
})

describe("claude full-access (S3)", () => {
  it("runs a tool without asking", async () => {
    const { emitted, permissions } = setup("full-access")
    await expect(call(permissions, "Bash", { command: "ls" }).result).resolves.toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
    })
    expect(emitted).toEqual([])
  })

  it("denies a dangerous rm with the safety-check message, without asking", async () => {
    const { emitted, permissions } = setup("full-access")
    const { result } = call(
      permissions,
      "Bash",
      { command: "rm -rf /" },
      { decisionReason: "dangerous" },
    )
    await expect(result).resolves.toEqual({
      behavior: "deny",
      message:
        "Claude Code's safety check blocked this command; the user did not reject it. Do not retry it.",
    })
    expect(emitted).toEqual([])
  })

  it("asks with ask_rule when a user ask rule matched", async () => {
    const { emitted, permissions } = setup("full-access")
    call(
      permissions,
      "Bash",
      { command: "rm -rf build" },
      { matchedAskRule: { source: "userSettings", toolName: "Bash" } },
    )
    expect(approvals(emitted)[0]).toMatchObject({
      fullAccessOverride: "ask_rule",
      prompt: "rm -rf build",
    })
  })

  it("asks with provider_check when the provider flagged a non-Bash tool", async () => {
    const { emitted, permissions } = setup("full-access")
    call(permissions, "Write", { file_path: "/etc/hosts" }, { decisionReason: "outside workspace" })
    expect(approvals(emitted)[0]).toMatchObject({
      fullAccessOverride: "provider_check",
      requestKind: "file-change",
    })
  })
})

describe("claude auto-accept-edits (S4)", () => {
  it("edits without asking and asks for Bash", async () => {
    const { emitted, permissions } = setup("auto-accept-edits")
    await expect(call(permissions, "Edit", { file_path: "a.ts" }).result).resolves.toMatchObject({
      behavior: "allow",
    })
    expect(approvals(emitted)).toEqual([])
    const bash = call(permissions, "Bash", { command: "pnpm test" })
    expect(await pending(bash.result)).toBe(true)
    expect(approvals(emitted)).toHaveLength(1)
  })
})

describe("claude plan mode (S5)", () => {
  it("blocks writes when approvals are disabled", async () => {
    const { emitted, permissions } = setup("full-access", "plan")
    await expect(call(permissions, "Write", { file_path: "a.ts" }).result).resolves.toEqual({
      behavior: "deny",
      message:
        "This tool requires approval in Plan mode, but approvals are disabled for this thread.",
    })
    expect(approvals(emitted)).toEqual([])
  })

  it("ExitPlanMode publishes proposed_plan and denies so Claude stops, without an approval item", async () => {
    const { emitted, permissions } = setup("full-access", "plan")
    const { result } = call(permissions, "ExitPlanMode", { plan: "# Plan\n\n1. Do it" })
    const outcome = await result
    expect(outcome.behavior).toBe("deny")
    expect(outcome.behavior === "deny" && outcome.message).toContain("captured")
    expect(approvals(emitted)).toEqual([])
    const plan = items(emitted).find((item) => item.type === "proposed_plan") as ProposedPlanItem
    expect(plan).toMatchObject({
      markdown: "# Plan\n\n1. Do it",
      streaming: false,
      status: "completed",
    })
    allValid(emitted)
  })
})

describe("claude AskUserQuestion (S6)", () => {
  const input = {
    questions: [
      {
        question: "Which database?",
        header: "DB",
        options: [
          { label: "Postgres", description: "Relational" },
          { label: "", description: "dropped" },
          { label: "SQLite", description: "File", preview: "sqlite.db" },
        ],
        multiSelect: false,
      },
      {
        question: "Which features?",
        options: [
          { label: "Auth", description: "Login" },
          { label: "Billing", description: "Stripe" },
        ],
        multiSelect: true,
      },
      { question: "", options: [{ label: "x", description: "" }] },
    ],
  }

  it("publishes one user_input_request and answers allow with formed answers", async () => {
    const { broker, emitted, permissions } = setup("full-access")
    const { result, requestId } = call(permissions, "AskUserQuestion", input)
    expect(await pending(result)).toBe(true)
    const request = items(emitted).find(
      (item) => item.type === "user_input_request",
    ) as UserInputRequestItem
    expect(request.status).toBe("waiting")
    expect(request.questions).toEqual([
      {
        id: "Which database?",
        header: "DB",
        question: "Which database?",
        options: [
          { label: "Postgres", description: "Relational" },
          { label: "SQLite", description: "File", preview: "sqlite.db" },
        ],
        multiSelect: false,
      },
      {
        id: "Which features?",
        header: "Question 2",
        question: "Which features?",
        options: [
          { label: "Auth", description: "Login" },
          { label: "Billing", description: "Stripe" },
        ],
        multiSelect: true,
      },
    ])
    const answers = { "Which database?": "SQLite", "Which features?": ["Auth", "Billing"] }
    broker.respond(requestId, { answers })
    await expect(result).resolves.toEqual({
      behavior: "allow",
      updatedInput: {
        ...input,
        answers: { "Which database?": "SQLite", "Which features?": "Auth, Billing" },
      },
    })
    expect(items(emitted).at(-1)).toMatchObject({ status: "completed", answers })
    expect(approvals(emitted)).toEqual([])
    allValid(emitted)
  })

  it("aborting returns User cancelled tool execution.", async () => {
    const { permissions } = setup("full-access")
    const { result, controller } = call(permissions, "AskUserQuestion", input)
    controller.abort()
    await expect(result).resolves.toEqual({
      behavior: "deny",
      message: "User cancelled tool execution.",
    })
  })
})

describe("claude resume dialog (S7)", () => {
  function dialogSetup(idleCompaction: "ask" | "off" = "ask") {
    const emitted: ProviderEventBody[] = []
    const broker = new RequestBroker()
    const saved: string[] = []
    const dialog = new ClaudeResumeDialog({
      threadId: "t1",
      provider: "claude" as const,
      broker,
      emit: (body) => emitted.push(body),
      itemBase: (id) => {
        const at = "2026-01-01T00:00:00.000Z"
        return { id, runId: "r1", ordinal: 1, startedAt: at, updatedAt: at, completedAt: null }
      },
      idleCompaction: () => idleCompaction,
      disableIdleCompaction: () => saved.push("off"),
    })
    return { broker, emitted, dialog, saved }
  }

  function open(
    dialog: ClaudeResumeDialog,
    payload: Record<string, unknown>,
    dialogKind = "resume_return",
  ) {
    const controller = new AbortController()
    const result = dialog.onUserDialog(
      { dialogKind, payload },
      { signal: controller.signal, requestId: "d1" },
    )
    return { result, controller }
  }

  it("formats the question text exactly", () => {
    expect(resumeQuestionText(90, 250000)).toBe(
      "This session is 1h 30m old and uses 250,000 tokens. Compact it before continuing?",
    )
    expect(resumeQuestionText(45, 0)).toBe(
      "This session is 45m old and uses 0 tokens. Compact it before continuing?",
    )
  })

  it("publishes the question with the three options and compacts on the first answer", async () => {
    const { broker, emitted, dialog } = dialogSetup()
    const { result } = open(dialog, { sessionAgeMinutes: 90, estimatedTokens: 250000 })
    const request = items(emitted).find(
      (item) => item.type === "user_input_request",
    ) as UserInputRequestItem
    expect(request.questions).toEqual([
      {
        id: "This session is 1h 30m old and uses 250,000 tokens. Compact it before continuing?",
        header: "Resume session",
        question:
          "This session is 1h 30m old and uses 250,000 tokens. Compact it before continuing?",
        options: [
          {
            label: "Compact and continue",
            description: "Resume with a summary and use fewer tokens.",
          },
          { label: "Keep full history", description: "Resume without changing the conversation." },
          {
            label: "Don't ask again",
            description: "Keep full history and skip future resume prompts.",
          },
        ],
        multiSelect: false,
      },
    ])
    const id = request.questions[0]?.id ?? ""
    broker.respond(request.requestId, { answers: { [id]: RESUME_COMPACT_ANSWER } })
    await expect(result).resolves.toEqual({ behavior: "completed", result: "compact" })
    expect(items(emitted).at(-1)).toMatchObject({ answers: { [id]: "Compact and continue" } })
    allValid(emitted)
  })

  it("keeps the history, and Don't ask again persists idleCompaction=off", async () => {
    const keep = dialogSetup()
    const first = open(keep.dialog, { sessionAgeMinutes: 5, estimatedTokens: 10 })
    const firstItem = items(keep.emitted)[0] as UserInputRequestItem
    keep.broker.respond(firstItem.requestId, {
      answers: { [firstItem.questions[0]?.id ?? ""]: RESUME_KEEP_ANSWER },
    })
    await expect(first.result).resolves.toEqual({ behavior: "completed", result: "continue" })
    expect(keep.saved).toEqual([])

    const never = dialogSetup()
    const second = open(never.dialog, {})
    const secondItem = items(never.emitted)[0] as UserInputRequestItem
    expect(secondItem.questions[0]?.question).toBe(
      "This session is 0m old and uses 0 tokens. Compact it before continuing?",
    )
    never.broker.respond(secondItem.requestId, {
      answers: { [secondItem.questions[0]?.id ?? ""]: "Don't ask again" },
    })
    await expect(second.result).resolves.toEqual({ behavior: "completed", result: "continue" })
    expect(never.saved).toEqual(["off"])
  })

  it("does not ask with idleCompaction=off", async () => {
    const { emitted, dialog } = dialogSetup("off")
    const { result } = open(dialog, { sessionAgeMinutes: 90, estimatedTokens: 250000 })
    await expect(result).resolves.toEqual({ behavior: "completed", result: "continue" })
    expect(emitted).toEqual([])
  })

  it("cancels another dialog kind and a cancelled resume prompt", async () => {
    const { emitted, dialog } = dialogSetup()
    await expect(open(dialog, {}, "other_kind").result).resolves.toEqual({ behavior: "cancelled" })
    expect(emitted).toEqual([])
    const { result, controller } = open(dialog, { sessionAgeMinutes: 1 })
    controller.abort()
    await expect(result).resolves.toEqual({ behavior: "cancelled" })
  })
})

describe("Aivora's own tools", () => {
  const name = "mcp__aivora_app__save_lote"
  const own = { mcpServer: { name: "aivora_app", source: "sdk" } }

  it.each(["default", "plan"] as const)("run without a card in %s mode", async (mode) => {
    const { permissions, emitted } = setup("approval-required", mode)
    expect(await call(permissions, name, {}, own).result).toMatchObject({ behavior: "allow" })
    expect(approvals(emitted)).toEqual([])
  })

  it.each([
    [
      "a configured server with the same name",
      { mcpServer: { name: "aivora_app", source: "user" } },
    ],
    ["another server", { mcpServer: { name: "mail", source: "user" } }],
    ["an ask rule of the user", { ...own, matchedAskRule: { toolName: name } }],
  ])("still ask for %s", async (_name, extra) => {
    const { permissions, emitted } = setup("approval-required")
    const { result } = call(permissions, name, {}, extra)
    expect(await pending(result)).toBe(true)
    expect(approvals(emitted)).toHaveLength(1)
  })
})
