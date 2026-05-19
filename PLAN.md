# Claude Remote-Control: Architecture & Plan

> Hands-free, multi-instance orchestration for Claude Code.
> One hub, many Claudes, any interface (voice, terminal, web, phone).

## What we're building

You currently run one Claude Code instance per repo and visually scan to see which one needs you. We want to flip that: each Claude becomes a "participant" connected to a central **hub**, and the hub serializes their attention requests through whatever interface you happen to be using — earbuds on a run, a terminal at the desk, a web app from a coffee shop, a watch.

The voice case drives the design (it's the strictest latency target and the hardest UX), but the architecture is **interface-agnostic**. The hub speaks a clean event protocol; voice is just one client.

---

## Core invariants (design rules)

1. **One protocol, many clients.** The hub never knows or cares whether the human is wearing earbuds or typing. Clients negotiate capabilities (text-only, audio-streaming, etc.) on connect.
2. **Wrappers, not forks.** `claude remote-control --name=X` wraps the real `claude` binary. No patches, no MITM proxies. If Anthropic ships a breaking change, we fix one shim.
3. **Hooks for signal, PTY for control.** Hooks are the most reliable way to know *when* Claude wants input (deterministic, in-process). Injecting the user's reply uses a PTY around `claude` so we don't fight stdin buffering.
4. **Fail toward the terminal.** If the hub is unreachable, the wrapper degrades gracefully to a normal interactive `claude` session. You should never be locked out of your own Claude because a websocket dropped.
5. **Local-first, network-optional.** Default deployment is the hub on your laptop, phone on Tailscale. No cloud required, no data leaves your machines. Cloud is an option for "I want to use this from anywhere."

---

## System architecture

```
            ┌──────────────────────────────────────────────────────┐
            │                    HUB (one process)                 │
            │                                                      │
            │   ┌──────────┐   ┌──────────┐   ┌────────────────┐   │
            │   │ Wrapper  │   │ Client   │   │   Orchestrator │   │
            │   │ Registry │←→ │ Registry │←→ │  (turn-taking) │   │
            │   └────┬─────┘   └────┬─────┘   └────────────────┘   │
            │        │              │                              │
            │  ┌─────┴────────┐  ┌──┴──────────────┐               │
            │  │  Wrapper WS  │  │   Client WS     │               │
            │  └──────┬───────┘  └────────┬────────┘               │
            └─────────┼───────────────────┼────────────────────────┘
                      │                   │
       ┌──────────────┼──────────┐        │
       │              │          │        │
   ┌───▼────┐   ┌─────▼──┐   ┌───▼────┐   │
   │Wrapper │   │Wrapper │   │Wrapper │   │
   │backend │   │frontend│   │ infra  │   │
   │  ┌──┐  │   │  ┌──┐  │   │  ┌──┐  │   │
   │  │CC│  │   │  │CC│  │   │  │CC│  │   │
   │  └──┘  │   │  └──┘  │   │  └──┘  │   │
   └────────┘   └────────┘   └────────┘   │
                                          │
                              ┌───────────┼───────────┐
                              │           │           │
                          ┌───▼───┐  ┌────▼───┐  ┌────▼────┐
                          │ Voice │  │  Term  │  │   Web   │
                          │client │  │ client │  │ client  │
                          │(phone)│  │ (TUI)  │  │ (PWA)   │
                          └───────┘  └────────┘  └─────────┘
```

Three node types:

- **Hub** — single process, owns all state. Stateless across restarts is fine; in-memory + a `.sqlite` for audit log is plenty.
- **Wrapper** — `claude remote-control --name=X`, one per repo. Wraps a `claude` process in a PTY, holds a websocket to the hub.
- **Client** — anything that gives the human attention. Voice client is the headline feature; terminal/web clients are also first-class.

---

## The protocol (interface-agnostic)

All hub ↔ wrapper and hub ↔ client messages are JSON over websocket. One envelope shape, discriminated by `type`.

### Wrapper → Hub events

```json
{ "type": "register", "name": "backend", "repo_path": "/Users/me/repos/backend", "capabilities": ["text_input", "interrupt"] }
{ "type": "needs_input", "id": "ev_123", "reason": "permission_prompt", "message": "Allow Bash(git push)?", "priority": "blocking" }
{ "type": "needs_input", "id": "ev_124", "reason": "idle_prompt", "message": "I've finished the migration — want me to run the tests?", "priority": "normal" }
{ "type": "status", "state": "working", "summary": "running tests" }
{ "type": "finished", "summary": "PR ready, 3 tests added" }
```

### Hub → Wrapper commands

```json
{ "type": "inject_input", "for": "ev_123", "text": "yes, run tests then commit" }
{ "type": "interrupt" }                  // ESC-equivalent
{ "type": "set_priority", "priority": "muted" }  // ignore this Claude for now
```

### Client ↔ Hub

```json
// client → hub
{ "type": "register", "modalities": ["audio_in", "audio_out", "text"], "transport": "webrtc" }
{ "type": "accept_attention", "wrapper": "backend", "event_id": "ev_123" }
{ "type": "user_response", "wrapper": "backend", "event_id": "ev_123", "text": "yes, do it" }

// hub → client
{ "type": "attention_request", "wrapper": "backend", "event_id": "ev_123", "speak": "Backend wants permission to run git push. Allow?", "priority": "blocking" }
{ "type": "queue_update", "queued": [{"wrapper": "frontend", "summary": "finished"}, {"wrapper": "infra", "summary": "needs input"}] }
```

That's it. Add fields as we need them, never remove.

---

## Component breakdown

### The wrapper: `claude remote-control --name=X`

A small Node or Go binary. On startup:

1. Resolve the repo (use `cwd` or `git rev-parse --show-toplevel`).
2. Read/write `.claude/settings.local.json` to install HTTP hooks pointing at the hub:

   ```json
   {
     "hooks": {
       "Notification": [{
         "matcher": "*",
         "hooks": [{
           "type": "http",
           "url": "http://localhost:7681/hook",
           "headers": { "X-Wrapper-Name": "backend" }
         }]
       }],
       "Stop": [{
         "matcher": "*",
         "hooks": [{
           "type": "http",
           "url": "http://localhost:7681/hook",
           "headers": { "X-Wrapper-Name": "backend" }
         }]
       }]
     }
   }
   ```

   (The hub exposes a local HTTP port purely for hooks since they have to be fast and synchronous. Wrapper ↔ hub for everything else is a websocket.)

3. Spawn `claude` in a PTY (Node's `node-pty`, Go's `creack/pty`). Pass through stdin/stdout/stderr so the user's terminal still works normally — you should be able to use this exactly like vanilla `claude`.
4. Open a websocket to the hub. Send `register`. Hold it open, reconnect with backoff on drop.
5. When the hub sends `inject_input`, write the text + `\n` to the PTY's stdin. That's exactly the same as if the user typed it.
6. When the hub sends `interrupt`, send ASCII ESC to the PTY (`\x1b`). That's how Claude Code interrupts.

**Why not parse stream-json from claude directly instead of using hooks?** Hooks fire deterministically and are version-stable; stream-json output mode is more brittle and means you can't use Claude in its normal interactive mode. We want the wrapper to feel invisible — you should be able to `claude remote-control` and have everything work exactly like `claude` does today, plus the extra remote channel.

### The hub

A single process, ~500 lines tops in v1. Picks: Python (Pipecat is Python) or TypeScript (better for the wrapper too). I'd start in **Python** so we can drop Pipecat in directly for the voice client backend.

Responsibilities:
- WebSocket server for wrappers (`/wrapper`).
- WebSocket server for clients (`/client`).
- HTTP endpoint for hooks (`/hook`). Validates `X-Wrapper-Name`, dispatches event to wrapper's session, and importantly *responds immediately* (200 OK) — Claude Code hooks block until you respond, and a Notification hook doesn't need a response payload.
- **Orchestrator**: priority queue of attention requests. Rules:
  - `blocking` (permission prompts) > `normal` (idle prompts / finished) > `status`.
  - FIFO within a priority class.
  - Never preempt the active client→user exchange. New events go on the queue; if a `blocking` comes in while a `normal` is being delivered, finish the current sentence then announce the upgrade.
  - "Active wrapper" state machine: `idle → speaking → listening → routing → idle`. Hub stays in `listening` until the active client returns a `user_response` or times out.
- Audit log to SQLite: every event, every response, every routing decision. Cheap and saves your sanity when debugging "why didn't it route to X."

### Clients

The whole point of separating the protocol is that we can build any client we want. Three to plan for:

#### Terminal client (build first — easiest dogfood)

A `claude-rc tui` command. Curses/ratatui dashboard listing all connected wrappers, their states, and pending events. Pressing a number key accepts that wrapper's event and opens an inline input. This is *very fast to build* and gives us a real client to test the hub against before voice.

#### Web client / PWA (build second)

React + WebRTC. Shows the same queue as the TUI but renders nicely on phone. Already useful as the "I'm walking around the house" interface. Can be installed as a PWA on Android/iOS, no app store hassle. Becomes the *shell* for the voice client.

#### Voice client (build third, biggest payoff)

The PWA + Pipecat. Architecture:

```
[Pixel Buds] ←BT→ [Phone PWA] ←WebRTC→ [Pipecat agent] ←WS→ [Hub]
```

Pipecat handles:
- WebRTC transport (use Daily or LiveKit as the SFU; both have free tiers).
- VAD with Silero.
- STT (start with **Deepgram** for the streaming + utterance-end events; Whisper as a fallback for offline).
- TTS (start with **Cartesia** — fastest streaming TTS right now, ~75ms TTFB; ElevenLabs for prettier voices when latency matters less).
- Turn detection (Pipecat has a built-in semantic endpointing model).
- Barge-in (interrupts TTS when user starts talking — Pipecat handles this automatically).

The Pipecat agent doesn't run an LLM in the conventional sense — it's a thin pipeline:

```
TransportInput → VAD → STT → [hub bridge processor] → TTS → TransportOutput
```

Where `[hub bridge processor]` is a custom Pipecat `FrameProcessor` that:
- Forwards transcribed `user_response` frames to the hub.
- Receives `attention_request` messages from the hub and emits TTS frames.
- Manages "which wrapper am I currently routing to" state.

Voice client UX details worth committing to from v1:

- **Identity prefix.** Every TTS utterance starts with `"<Name>:"` ("Backend:", "Frontend:"). Don't try to do it with distinct voices alone — voices aren't distinct enough at jogging-attention levels.
- **Earcon before identity.** A 200ms tone per wrapper (different pitch each). The brain learns these in a day. Cheaper than voice differentiation and works during wind noise.
- **Auto-listen after TTS.** Pipecat's VAD + turn detection means we don't need a wake word. After the bot speaks, we listen until utterance-end (typically 600ms silence + semantic check).
- **Tap to interrupt.** Pixel Buds single-tap pauses media. Map that to "skip current Claude / mark not now."
- **Long-tap to hold.** Stops queue delivery until you long-tap again. Useful on hills.
- **No barge-in for blocking prompts.** Permission requests get spoken in full before listening — you don't want to accidentally `yes` a `rm -rf` because of a stray cough.

---

## Non-voice interfaces (not an afterthought)

Three reasons to design these in alongside voice:

1. **Dogfooding speed.** Terminal client works before we touch audio.
2. **Replaces the Claude app.** A web PWA pointed at our hub gives you everything the official app gives you (queue view, message-passing) on your own infrastructure, with your own UX choices.
3. **Composability.** A Slack client. A watch client. A `claude-rc cli answer backend yes` one-shot. All of these are the same shape: subscribe to events, respond to events.

Suggested client roadmap:
- v0.1: Terminal (ncurses / ratatui)
- v0.2: Web PWA, text-only
- v0.3: Voice via PWA + Pipecat
- v0.4: CLI one-shots (`claude-rc next`, `claude-rc answer <name> <text>`) for scripting
- v0.5: Slack/Discord client (notification + reply)

---

## Deployment

Three modes, increasing in complexity:

### Local-only (recommended start)

- Hub runs as a `launchd` / `systemd` service on your laptop, listens on `localhost:7681`.
- Wrappers connect to `localhost`.
- Terminal client is local.
- Voice + web clients are local too: phone joins your **Tailscale** network, hub is reachable via the tailnet hostname. Zero exposed ports.
- This is plenty for personal use. Build voice deployment around this first.

### Single-machine cloud

- Hub on a $5/month VPS (Hetzner, Fly machines, etc.).
- Wrappers tunnel out from your laptop via wss.
- Voice: phone hits the VPS over WebRTC.
- For Pipecat, you need a WebRTC SFU. **Daily** has a free tier (Pipecat-native). **LiveKit Cloud** also has free tier. Self-hosted LiveKit on the same VPS is fine if you don't mind the setup.

### Multi-user

We don't need this and shouldn't build for it. If you ever do, add an auth layer at the hub websocket (Tailscale-style identity, or just a long-lived bearer token per device).

---

## Phased plan

### Phase 0: Scaffold (½ day)
- Repo layout (monorepo: `hub/`, `wrapper/`, `clients/term/`, `clients/web/`, `clients/voice/`, `proto/`).
- Define the JSON protocol in `proto/` (just types — TypeScript + Python dataclasses generated from one source if we feel fancy; otherwise hand-keep them in sync).
- Stub hub with WS endpoints that log everything.

### Phase 1: Wrapper + Terminal client (1–2 days)
- Wrapper: spawn `claude` in PTY, pass through stdin/stdout, install hooks, hold WS to hub.
- Hub: route hook events to active client, route `user_response` back to wrapper PTY.
- Terminal client: ratatui dashboard, pick wrapper, type response, submit.
- **Dogfoodable end of phase 1.** This already replaces "scan tmux panes" with one focused view.

### Phase 2: Web client (1 day)
- React + Vite PWA. WebSocket to hub. Same UX as terminal client but on the phone.
- Installable as PWA. Push notification when a `blocking` event arrives (use Web Push API).

### Phase 3: Voice via Pipecat (2–3 days)
- Pipecat agent process. WebRTC transport via Daily or LiveKit.
- Wire PWA to grab the mic and join the WebRTC room.
- Identity prefix + earcons.
- Tap-gesture → "skip" mapping via the phone's media-session API (Pixel Buds taps come through as media keys).

### Phase 4: Polish (ongoing)
- Per-wrapper voice/earcon assignment.
- Confirmation read-back for `blocking` prompts (`"Backend wants to run git push. Say yes or no."`).
- Mute commands ("Pause backend for 10 minutes").
- "Status check" command ("What's everyone doing?") → hub generates a summary, TTS speaks it.

---

## Open questions / decisions to make

1. **Wrapper language: Node or Go.** Node is easier to ship and `node-pty` is well-trodden. Go has a smaller binary and cleaner long-running service story. *Lean: Node for v1.*
2. **Hub language: Python or TS.** Python = Pipecat integration is trivial; TS = same language as wrapper, easier protocol sharing. *Lean: Python, but keep the surface area at the hub small enough that we could rewrite if it hurts.*
3. **STT/TTS provider lock-in.** Pipecat abstracts this, but pricing matters. Deepgram + Cartesia is the latency-optimized pair right now. Total cost for solo use is well under $10/month.
4. **Where does the Pipecat agent live?** Same process as hub? Separate? Separate is cleaner (the hub stays mode-agnostic), but adds a hop. *Lean: separate process, both running on same machine for v1.*
5. **Conflict with Anthropic's official Agent Teams feature?** Different problem — Agent Teams is multi-Claude *within* one repo coordinating with each other. We're cross-repo with the *human* as the coordinator. They compose fine; one of our wrappers could itself be an Agent Teams lead.

---

## Hardware note: the "dorky headset" question

For running in wind, the Pixel Buds' mics will struggle no matter how good our software is — they're omnidirectional and sit outside the wind shadow of your head. Two paths if VAD keeps misfiring:

- **Bone-conduction headset with boom mic.** Shokz OpenComm2 or OpenMeet — mic sits at the corner of your mouth, ears stay open for traffic, bone conduction for the audio. About $160. Looks dorky, works great.
- **Earbuds + lapel mic.** Cheap lavalier clipped near your collar, paired separately. Less elegant, even dorkier.

Either way, the software should handle it transparently: it's just a different audio input device to the phone. Pipecat doesn't care.

The thing worth doing *in software* regardless of hardware: **noise suppression before STT**. RNNoise client-side or Krisp's API server-side. This drops wind-noise false-triggers by an order of magnitude.

---

## Borrowable prior art

Things we should read/steal from before building:

- [`disler/claude-code-hooks-mastery`](https://github.com/disler/claude-code-hooks-mastery) — has TTS-on-hook already wired up. Steal the hook payload parsing.
- [`adamwulf/ittybitty`](https://github.com/adamwulf/ittybitty) — tmux-based multi-Claude orchestrator. Their wrapper-pattern is similar to ours; check how they handle PTY injection.
- [`claude-swarm`](https://birdythedev.github.io/claude-swarm/) — Rust TUI dashboard. Good reference for the terminal client UX.
- Pipecat's `examples/voice-bot/` — copy-paste starting point for the voice client.
- LiveKit's "agent" docs if we end up picking LiveKit over Daily.

Worth noting: there's an [open Anthropic issue (#26394)](https://github.com/anthropics/claude-code/issues/26394) asking for cross-project multi-Claude monitoring. Whatever we build here is potentially a direct answer to that.

---

## What this is NOT

To keep scope sane, explicit non-goals for v1:

- Not a Claude Code replacement — we wrap it, we don't reimplement.
- Not a multi-user system — single human, multiple Claudes.
- Not trying to be "smart" about which Claude to talk to — strict priority + FIFO, human in the loop.
- Not building our own SFU, STT, or TTS — we glue best-in-class providers.
- Not solving "Claude in Claude" — wrappers don't talk to each other except via the human.
