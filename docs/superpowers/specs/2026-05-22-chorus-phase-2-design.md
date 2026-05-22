# Chorus Phase 2 Design

> Status: brainstorm complete, ready for plan-writing. Date: 2026-05-22.
> Sibling docs: [`PLAN.md`](../../../PLAN.md) (overall architecture), [`docs/engineering-notes.md`](../../engineering-notes.md) (Phase 1 lessons), [`docs/superpowers/plans/2026-05-18-chorus-phase-0-1.md`](../plans/2026-05-18-chorus-phase-0-1.md) (Phase 0+1 plan).

## Goal

Add a **phone-shaped PWA client** that speaks attention prompts out loud and lets the user reply or nudge any wrapped Claude. The PWA is deliberately throwaway scaffolding for voice — not a destination UI. Polish goes into the voice loop and into settings/config that voice can't carry. Anything voice will replace later is kept rough on purpose.

## Why this shape (locked decisions from the brainstorm)

These were settled with the user during the brainstorming session and are explicit constraints on the design — pushing back on any of them means revisiting the brainstorm, not adjusting in-flight.

- **PWA is throwaway scaffolding for voice.** The interface is moving toward "pure voice / coffee mode." Don't over-polish phone visuals that voice will replace.
- **Voice floor for Phase 2 = TTS-out only.** Phone reads new attention requests aloud via the browser's Web Speech API (`SpeechSynthesisUtterance`). Reply by tap or text. Voice-in (STT) stays in Phase 3 — by then we'll know which prompts actually want a voice reply.
- **Local deployment via Tailscale.** Hub on the laptop, phone on the tailnet, HTTPS via `tailscale cert`. No VPS, no exposed ports.
- **Outbound nudge is in scope.** The PWA can send free-form text to any wrapped Claude at any time, not only in response to an attention request.
- **Presence + subscribe is deferred.** With manual wrapping (below), the "active set" is implicit — you only wrap the Claudes you want in the chorus. The concept revives when auto-wrapping lands later.
- **Manual wrapper invocation stays this phase.** No shell integration, no `claude.cmd` PATH shim, no `chorus install-shell`. User keeps typing `npm run wrapper -- --name=foo` until chorus has proven its value in daily use. Wrap-by-default is a design target, just not for this phase.
- **Hard constraint: zero effect on VS Code's claude usage, MCP, `claude --print`, or any programmatic spawn of `claude`.** When shell integration does land later, it must be shell-only (alias/function), never a PATH shim. The PWA / hub / wrapper code in this phase must not assume anything about how `claude` is launched.

## Scope

### In
- New workspace `clients/web/` — Vite + React + TypeScript PWA reusing `@chorus/proto`.
- Protocol delta in `@chorus/proto`: a new `nudge` message (client → hub) and `inject_input.forEvent` made optional.
- Hub: handle the new `nudge` message; serve the built PWA as static assets; add an optional TLS listener for `wss://` PWA connections.
- TTS readback in the PWA via `window.speechSynthesis`. Identity prefix `"<Name>: …"`. Toggle to mute. Suppressed while an input is focused.
- One-time setup script and documented smoke procedure on real `claude`.

### Out (explicit non-goals — do not let these creep in)
- Shell integration / wrap-by-default in any form.
- Presence + subscribe (the active-set toggle).
- Web Push API / OS-level notifications when the PWA is closed.
- Any STT or voice-input.
- SQLite audit log.
- Multi-user auth, identities, sessions.
- Hub-as-service installer (launchd / systemd / Windows service).
- VPS deployment.

## Architecture

No new node types. The PWA is a second client connecting to the existing hub. Wrappers are unaffected by anything except a recompile against the updated proto package.

```
   ┌──────────────────────── Hub ──────────────────────────────────┐
   │  /wrapper WS · /client WS · POST /hook · /health              │
   │  WrapperRegistry · ClientRegistry · Orchestrator              │
   │  + nudge handler                                       NEW    │
   │  + TLS listener for PWA clients (optional)             NEW    │
   │  + static-serve clients/web/dist/                      NEW    │
   └─────────────▲──────────────────────────────▲──────────────────┘
                 │ ws://127.0.0.1               │ ws:// (TUI)
                 │                              │ wss:// over Tailscale (PWA)
   ┌─────────────┴─────────────┐   ┌────────────┴──────────────┐
   │  Wrappers (unchanged)     │   │  Clients                  │
   │  manually launched        │   │   ┌─────────┐  ┌────────┐ │
   │  via `chorus-wrapper`     │   │   │  TUI    │  │ PWA    │ │ NEW
   │  · accepts inject_input   │   │   └─────────┘  └────────┘ │
   │    with no forEvent       │   └───────────────────────────┘
   └───────────────────────────┘
```

**Two new flows:**

- **Outbound nudge (PWA → hub → wrapper):** PWA sends `{ type: "nudge", wrapper, text }`. Hub looks up the wrapper, forwards `{ type: "inject_input", text }` (no `forEvent`). The wrapper writes `text + EOL` to the PTY — Claude sees it exactly as if the user typed.
- **TTS on attention (PWA-local):** every incoming `attention_request` is also queued for `SpeechSynthesisUtterance`. No hub involvement.

**Routing:** wrappers and the TUI keep using the existing `ws://127.0.0.1:7681` plain listener (both are local to the laptop). The PWA uses the new TLS listener (default `:7682`) bound to the tailnet hostname. If TLS env vars are unset, the TLS listener is skipped with a warning and the plain listener still serves wrappers + TUI — preserves "fail toward the terminal."

## Protocol additions (`@chorus/proto`)

### `NudgeMessage` (new, client → hub)

```ts
export const NudgeMessage = z.object({
  type: z.literal("nudge"),
  wrapper: z.string(),
  text: z.string(),
});
```

Added to the existing `ClientToHubMessage` discriminated union alongside `register`, `accept_attention`, `user_response`.

### `InjectInputMessage.forEvent` is now optional

```ts
export const InjectInputMessage = z.object({
  type: z.literal("inject_input"),
  forEvent: z.string().optional(),
  text: z.string(),
});
```

When the hub routes a `nudge`, it sends `inject_input` without `forEvent`. The wrapper handler is unchanged — it already writes `text + EOL` for `inject_input` regardless. The semantic difference (reply consumes a queued event; nudge does not) lives in the hub: replies still flow through `Orchestrator.routeUserResponse`; nudges bypass the queue entirely.

That is the complete protocol delta for Phase 2.

## Hub changes (`hub/`)

### `nudge` case in `onClientSocket`

In the existing client message switch (`hub/src/index.ts`), add:

```ts
if (parsed.type === "nudge") {
  const wrapper = wrappers.get(parsed.wrapper);
  if (!wrapper) return;
  const msg: InjectInputMessage = { type: "inject_input", text: parsed.text };
  try { wrapper.socket.send(JSON.stringify(msg)); } catch { /* socket gone */ }
}
```

No orchestrator change. No registry change.

### Optional TLS listener for the PWA

Driven by env vars, all optional:

| Var | Default | Meaning |
| --- | --- | --- |
| `CHORUS_HUB_TLS_PORT` | `7682` | TLS listener port. Skip listener entirely if cert/key missing. |
| `CHORUS_HUB_TLS_CERT` | _unset_ | Path to a PEM cert (from `tailscale cert <hostname>`). |
| `CHORUS_HUB_TLS_KEY`  | _unset_ | Path to the matching key. |

Behavior:
- If cert + key resolve to readable files, bind an `https.createServer({ cert, key }, app)` on the TLS port, attach the same `wrapperWss`/`clientWss` upgrade handler, and serve `clients/web/dist/` via `express.static`.
- If either is missing or unreadable, log a single warning at startup and skip TLS. The plain listener still serves wrappers, the TUI, and `/hook` as today.
- The TLS listener may also be sent the same hooks endpoint — but Claude Code hooks always originate locally and target `http://127.0.0.1:7681/hook`, so the TLS listener doesn't need `/hook` and we leave it off (no exposed hook URL on the tailnet).

### Static PWA serving

When TLS is enabled, mount `express.static(path.join(__dirname, "../../clients/web/dist"))` at root. PWA loads, then opens a same-origin `wss://…/client` WebSocket.

If `clients/web/dist/` doesn't exist (PWA not yet built), serve a one-line HTML page saying "build the PWA first" so the failure mode is obvious.

## Wrapper changes (`wrapper/`)

**Essentially none.** The proto-package rebuild propagates the `forEvent`-optional schema. The wrapper's existing `inject_input` handler writes `text + EOL` to the PTY regardless of whether `forEvent` is set — this already does the right thing for nudges. Confirm with a unit test that an `inject_input` message with no `forEvent` is accepted by the wrapper's parser.

## PWA (`clients/web/`)

### Stack

- **Vite** + **React 18** + **TypeScript**
- **zod** for protocol validation — depends on `@chorus/proto`
- **vite-plugin-pwa** for the manifest + minimal service worker (enough for "Add to Home Screen" on iOS 16.4+ and Android)
- One stylesheet, hand-written. No CSS framework. This is throwaway scaffolding.
- No router (single-screen). No state library (`useState` + a single React context for the hub connection).

### File layout

```
clients/web/
├── package.json
├── tsconfig.json
├── vite.config.ts
├── index.html
├── public/
│   ├── manifest.webmanifest
│   └── icons/ (placeholder, doesn't have to be polished)
├── src/
│   ├── main.tsx            // mounts <App />
│   ├── App.tsx             // root component
│   ├── hubClient.ts        // WS to hub with reconnect (port of clients/term/src/hubClient.ts)
│   ├── components/
│   │   ├── Header.tsx      // connection status + TTS toggle
│   │   ├── WrapperList.tsx // queue_update view + expandable nudge box
│   │   └── Inbox.tsx       // attention_request cards with quick yes/no + text
│   ├── tts.ts              // speak(text) + mute() + suppressIfTyping
│   └── settings.ts         // localStorage: hub URL + ttsEnabled
└── tests/
    ├── App.test.tsx
    ├── components/...
    └── tts.test.ts
```

### Screens

One screen, three regions, top-to-bottom:

1. **Header** — `[●] connected` / `[○] reconnecting…` plus a TTS speaker toggle. First-run shows a "hub URL" text field; once set it's stored in `localStorage` and the field hides.
2. **Wrapper list** — every wrapper from the latest `queue_update`, rendered as `name · state · summary?`. Tap a row to expand a nudge box (free-form text + "send" button → `nudge` message). Re-tap collapses.
3. **Inbox** — pending attention requests as cards, newest at top. Each card shows wrapper name + the prompt message + a priority chip + three actions: `yes`, `no`, and a text input. Tapping any of them sends a `user_response` consuming that event.

Rough visual fidelity is intentional. No animations beyond CSS transitions. No skeleton states. No empty-state illustrations.

### TTS readback

`tts.ts`:

```ts
const queue: SpeechSynthesisUtterance[] = [];
let muted = false;

export function speak(wrapper: string, message: string): void {
  if (muted) return;
  const u = new SpeechSynthesisUtterance(`${wrapper}: ${message}`);
  u.rate = 1.05;
  queue.push(u);
  if (!speechSynthesis.speaking) speechSynthesis.speak(u);
}

export function mute(): void {
  muted = true;
  speechSynthesis.cancel();
  queue.length = 0;
}

export function unmute(): void { muted = false; }
```

Rules:
- Suppress speaking while any `<input>` or `<textarea>` is focused (check `document.activeElement` in the speak path; if focused, defer by attaching a `blur` once-listener).
- Mute toggle persists in `localStorage`.
- No barge-in handling for blocking prompts — voice-in is Phase 3.
- iOS quirks: `speechSynthesis.speak` must be called from a user gesture the first time per browsing context. On first hub connect, show a one-time "Enable voice" button that calls `speak("Chorus", "ready")` to unlock the API. After that it works for subsequent utterances.

### Connection

`hubClient.ts` is structurally a port of `clients/term/src/hubClient.ts`:
- Open `new WebSocket(url)` to `wss://<sameOrigin>/client` (or whatever is in `localStorage`).
- Reconnect with exponential backoff capped at 10s.
- On every message, `ClientToHubMessage`-validate with zod and dispatch to React state via context.

### Installability

`vite-plugin-pwa` config: `registerType: 'autoUpdate'`, minimal manifest with name "Chorus", icons in `public/icons/` (placeholder squares are fine), `display: 'standalone'`. No offline caching of API data — punt offline behavior to a later phase.

## Deployment & install

**One-time setup (Windows / PowerShell, the user's primary shell):**

```powershell
# From repo root
npm install
npm run build:web                      # new root script wrapping `npm -w clients/web run build`

tailscale cert laptop.tail1234.ts.net  # produces .crt + .key (gitignored)

# .env at repo root (gitignored):
#   CHORUS_HUB_TLS_PORT=7682
#   CHORUS_HUB_TLS_CERT=./laptop.tail1234.ts.net.crt
#   CHORUS_HUB_TLS_KEY=./laptop.tail1234.ts.net.key

npm run hub
```

Add `scripts/setup-tls.ps1` that bundles the build + `tailscale cert` + `.env` write with sane defaults. Defer a cross-platform version until non-Windows demand exists.

**Per-session:**
- `npm run wrapper -- --name=<foo>` in any repo (unchanged from Phase 1).
- On the phone, open `https://laptop.tail1234.ts.net:7682/` while on Tailscale → *Add to Home Screen*. Subsequent launches go straight to the PWA.

**Discovery / first connect on the phone:** the PWA reads `localStorage.hubUrl`. If missing, it pre-fills with `wss://${location.host}/client` and shows the field. User confirms with one tap.

## Testing strategy

### Unit
- `proto/tests/nudge.test.ts` — `NudgeMessage.parse` accepts/rejects expected shapes; `InjectInputMessage` accepts a payload with no `forEvent`.
- `hub/tests/nudge.test.ts` (or extend `server.test.ts`) — a `nudge` message from a client forwards to the named wrapper as `inject_input` with no `forEvent`; unknown wrappers drop silently; the queue is untouched.
- `hub/tests/tls.test.ts` — TLS listener binds when both cert + key env vars resolve to readable files; skipped with a single warn-log when either is missing.
- `wrapper/tests/inject.test.ts` — `inject_input` with no `forEvent` is accepted and writes `text + EOL` to the PTY (use the existing `passthrough: false` + fake-claude test harness).

### PWA (Vitest + React Testing Library against jsdom)
- `App.test.tsx` — connects to a mock WS, receives `queue_update`, renders wrapper list; receives `attention_request`, fires TTS (mock `window.speechSynthesis`), card shows in inbox; tap-yes sends `user_response` with correct `eventId`; nudge box sends `nudge` with correct `wrapper`.
- `tts.test.ts` — mute clears queue + cancels active utterance; muted state is read from `localStorage`; speak is suppressed while a fake focused input is present.

### Integration
Extend `hub/tests/server.test.ts` with:
- TLS-listener happy path (use a self-signed cert generated in `beforeAll`).
- Nudge round-trip: client sends `nudge`, wrapper receives `inject_input` with no `forEvent`.

### Manual smoke (write `docs/phase-2-smoke.md` mirroring the Phase 1 smoke doc)
Real `claude`. Real phone on Tailscale. PWA installed. Trigger a permission prompt in a wrapped session → phone speaks `"<name>: Allow Bash(git status)?"` → tap `yes` on the phone → wrapper PTY receives `yes`. Then: type a free-form nudge from the phone → wrapped claude sees the text in its input. Note any rough edges (latency, iOS audio session, reconnect after laptop sleep) in the smoke doc — they inform Phase 3, not bug fixes today.

## Open questions

None blocking. Things to revisit later, not now:
- Should the hub auto-start as a Windows service? (Tied to wrap-by-default — wait until that phase.)
- How will Phase 3 voice-in coexist with the browser TTS? (Pipecat client likely replaces in-browser TTS; design TBD when Phase 3 starts.)
- iOS PWA push for "the PWA is closed but a blocking prompt arrives" — Web Push API is technically available on iOS 16.4+ for installed PWAs, but it's a project of its own and depends on having earned the right to be installed.

## References

- [`PLAN.md`](../../../PLAN.md) — overall architecture, voice client roadmap, deployment modes.
- [`docs/engineering-notes.md`](../../engineering-notes.md) — Phase 1 lessons: PTY line discipline, why two injection channels, hook-mapping is empirical, fail-toward-the-terminal as a structural property.
- [`docs/superpowers/plans/2026-05-18-chorus-phase-0-1.md`](../plans/2026-05-18-chorus-phase-0-1.md) — Phase 0+1 task-by-task plan; this design follows the same plan-writing conventions.
