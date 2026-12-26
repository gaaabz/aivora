/**
 * Test fixture: reports a boot failure whose payload is far larger than the IPC pipe
 * buffer, then exits. A send that is not awaited is provably truncated, so the parent
 * either never receives the message or receives an incomplete one.
 */
import { sendBootFailure } from "../../src/failure.ts"

const message = `fixture boot failure: ${"x".repeat(1_000_000)}`

await sendBootFailure(message)
process.exit(1)
