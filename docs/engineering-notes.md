# Engineering notes

Things that aren't visible from reading the code but that future maintainers (including future you) need to know. Read this before changing the wrapper, the PTY layer, or the hook→event mapping.

---

## 1. PTY line discipline: why there are two injection channels

`HubToWrapperMessage` has two distinct channels for sending input to the wrapped `claude` process:

- **`inject_input`** — for line-oriented input. Calls `PtyHost.writeInjectedInput(text)`, which appends `os.EOL` (`\r\n` on Windows, `\n` elsewhere). Use this for free-form text replies: "yes, run the tests then commit."
- **`inject_keys`** — for raw keystrokes. Calls `PtyHost.writeKeys(text)`, which writes the bytes verbatim with no trailing newline. Use this for single keys (`y`, `n`), arrow sequences (`\x1b[A`), or anything where an implicit Enter would corrupt the input.

**Why both?** A PTY runs *line discipline* by default. The child process gets buffered lines, not raw keystrokes — a single `y` byte sits in the kernel buffer until the user presses Enter. Most TUI applications, including Ink (which Claude Code uses), disable line discipline and read input in raw mode so they can react to each keypress immediately. That's how Claude's permission widget reads `y`/`n` and arrow keys.

If our wrapper only had `inject_input` we would always append `\r\n`, which works fine for the readline-style "enter your reply" prompts but corrupts navigation in raw-mode UIs (a stray `\n` after `y` may select the next field, retrigger, or be discarded depending on the widget). If we only had `inject_keys`, we'd be one-keystroke-at-a-time for line input.

When you don't know which the receiving UI needs, *empirically test it*. The smoke procedure in `docs/superpowers/plans/2026-05-18-chorus-phase-0-1.md` (Task 24) is set up to let you try both.

**Do not** "simplify" the protocol by removing `inject_keys` — the two-channel design is load-bearing for any UI that reads keys raw.

---

## 2. Testing PTY-driven code: the `passthrough: false` pattern

`PtyHost.start()` does three things by default:
1. Spawns the child in a real PTY.
2. Pipes the PTY's output to `process.stdout`.
3. Sets `process.stdin` to raw mode and forwards keystrokes to the PTY.

(2) and (3) are appropriate for the production CLI — they're how the wrapped terminal feels identical to vanilla `claude`. They're catastrophic in tests: piping output into the test runner's stdout pollutes output and `process.stdin.setRawMode(true)` keeps the event loop alive across tests.

The fix is `PtyHostOptions.passthrough: false` plus an `onData` callback. With both set:
- No mutation of `process.stdin` / `process.stdout` / `process.stdout.resize`.
- Every chunk emitted by the PTY is forwarded to the callback instead.
- `stop()` deterministically detaches any listeners — no leakage across tests.

This pattern is reusable for any class that owns terminal/process state — separate the side-effect of *piping host I/O* from the side-effect of *spawning the subprocess*. The class is then unit-testable without becoming a different class.

See `wrapper/tests/integration.test.ts` for the test wiring and `wrapper/tests/fakeClaude.mjs` for the standalone "fake claude" trick: a tiny Node script that sets stdin to raw mode and appends every received byte to a log file. The test polls the file to make exact-byte assertions about what the PTY actually delivered. This lets us prove the wrapper layer works end-to-end without needing real Claude in CI.

---

## 3. Hook event mapping is empirical, not specified

`hub/src/hookHandler.ts` maps Claude Code hook events to chorus event types:

| Claude event           | Chorus action                                          |
| ---------------------- | ------------------------------------------------------ |
| `Notification`         | enqueue normal-priority attention request              |
| `PermissionRequest`    | enqueue blocking-priority attention request            |
| `Stop`                 | update wrapper state to `finished` (no enqueue)        |
| `PostToolUseFailure`   | update wrapper state to `working` with tool-failure summary |

**These mappings are our best guess.** We don't actually know:
- Whether `Notification` fires for idle "Claude is waiting" prompts, for system notifications, or both.
- Whether `PermissionRequest` reliably fires for *every* tool that needs approval, or only some.
- What the `message` field actually looks like for each event (we use it directly as the human-facing prompt text).

The first time you run smoke with real `claude`, expect some of these mappings to be wrong. The fix is usually one-line in `hookHandler.ts`. Don't reorganize the architecture in response — just update the switch. When you do, leave a comment with the actual payload you observed so the next person doesn't have to re-derive it.

If a `Notification` arrives that's not actually a user-attention request (e.g., a system info popup), filter on the `message` content or add an explicit allow-list rather than turning off the whole event.

---

## 4. "Fail toward the terminal" is a structural property, not a runtime check

The architectural rule "if the hub is unreachable, the wrapper degrades gracefully to a normal interactive `claude` session" is upheld not by any runtime check but by the *shape* of the wrapper:

- `PtyHost` is started unconditionally and pipes stdin/stdout regardless of hub state.
- `HubClient.start()` is non-blocking — it never throws on initial failure, just schedules a reconnect.
- Settings installation is in a try/catch that swallows failure with a `console.error`.

If you ever find yourself thinking "I'll add a check to make sure the hub is reachable before…" — *don't*. The whole point is that the wrapper does the same work whether the hub is up or down. New features should preserve this: if the hub adds a new control message, the wrapper should handle the message-not-arriving case as part of the default no-op path.

Concretely: never add code that gates terminal I/O on hub state. Never replace stdin passthrough with hub-driven input. The hub is an *additive* channel; the terminal is always the source of truth for what the user can do locally.

---

## 5. Why HTTP for hooks, WS for control

Claude Code hooks fire as HTTP POST (synchronous, blocking until we respond). They have to be fast — we always respond 200 immediately and swallow any handler errors. See `hub/src/server.ts` `app.post("/hook", ...)`.

Everything else (`register`, `inject_input`, `attention_request`, `user_response`, etc.) goes over WebSocket, because both sides need to push messages asynchronously. There is no reason to fold the hook endpoint into the WS protocol — the asymmetric channel split mirrors what each side actually needs.

If you find yourself wanting to send a hook-like event over WS (or vice versa), check first whether you're solving a real problem or just chasing uniformity.

---

## 6. Wrapper-name collisions

`WrapperRegistry.register` closes any previously-registered wrapper with the same name and overwrites it. We log a warning when this happens (it's a footgun if you accidentally run two wrappers in the same repo, since their `claude` instances would hijack each other through the hub). For Phase 1 with a single user, this is acceptable; if we ever support multi-user or multi-session-per-repo, we'll need PID-suffixing or outright rejection on collision.
