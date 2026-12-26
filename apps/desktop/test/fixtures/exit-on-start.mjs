/**
 * Test fixture: a backend entry that dies during startup, used to prove main reports the
 * failure instead of waiting forever for a port.
 */
process.stderr.write("aivora-backend: fixture refusing to start\n")
process.exit(7)
