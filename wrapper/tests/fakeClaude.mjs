// Minimal stand-in for `claude`. Used by wrapper/tests/integration.test.ts.
//
// Sets stdin to raw mode (mirrors how real claude's permission UI reads keys)
// and appends every received byte to a log file specified by
// CHORUS_FAKE_CLAUDE_LOG. The test polls that file to verify what the PTY
// delivered to the child's stdin — exact-bytes assertions, no markers or
// chunking guesswork.
import fs from "node:fs";

const logFile = process.env.CHORUS_FAKE_CLAUDE_LOG;
if (!logFile) {
  console.error("fakeClaude: CHORUS_FAKE_CLAUDE_LOG env var is required");
  process.exit(2);
}

// Start with an empty log so the test reads only what arrives in this session.
fs.writeFileSync(logFile, "");

if (process.stdin.setRawMode) {
  process.stdin.setRawMode(true);
}
process.stdin.setEncoding("utf8");
process.stdout.write("FAKE_READY\n");

process.stdin.on("data", (chunk) => {
  fs.appendFileSync(logFile, chunk);
});

// Keep the process alive until the parent kills the PTY.
setInterval(() => {}, 60_000);
