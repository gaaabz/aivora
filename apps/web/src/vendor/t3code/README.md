# Vendored T3 Code helpers

Byte-identical copies of Effect-free helpers from T3 Code (MIT, see `LICENSE-t3code.md` at the repository root).
Do not edit these files; re-copy from the source instead.

T3 Code commit: `2dcd4a00af38c851ee6f78842fffecfcd5348fc9`

| File | Source path in T3 Code | `cmp` |
| --- | --- | --- |
| `pendingUserInput.ts` | `packages/client-runtime/src/state/pendingUserInput.ts` | identical |
| `claudeCompaction.ts` | `packages/shared/src/claudeCompaction.ts` | identical |
| `commandLabel.ts` | `packages/client-runtime/src/work-log/commandLabel.ts` | identical |
| `contextWindow.ts` | `apps/web/src/lib/contextWindow.ts` | identical |

None of these files imports Effect, `@t3tools/*` or `~/`.

Deviations from the requested layout:

- `apps/web/src/pendingUserInput.ts` imports `@t3tools/contracts`, `@t3tools/shared/*` and `@t3tools/client-runtime/*`, so it was skipped. The Effect-free module it builds on, `packages/client-runtime/src/state/pendingUserInput.ts`, is vendored instead.
- `commandLabel.ts` and `claudeCompaction.ts` do not live under `apps/web/src` in T3 Code; they come from `packages/client-runtime` and `packages/shared`.
