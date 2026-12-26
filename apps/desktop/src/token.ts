import { randomBytes } from "node:crypto"

/** 256 bits of entropy per launch. */
export const TOKEN_BYTES = 32

/**
 * Creates the bearer for exactly one launch.
 *
 * Called once when Electron main starts. The value lives in main's memory, reaches the
 * backend through its spawn environment and the renderer through the preload bridge, and
 * is never written to disk, never placed on a command line and never logged.
 */
export function createLaunchToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url")
}
