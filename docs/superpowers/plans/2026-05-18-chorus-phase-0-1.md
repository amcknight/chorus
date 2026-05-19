# Chorus Phase 0 + Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up a working multi-Claude orchestration system on Windows: one *hub* process that receives Claude Code hook events from any number of *wrappers* (each wrapping a `claude` CLI in a PTY), routes attention requests to a *terminal client*, and pipes the human's reply back into the right Claude. End of Phase 1 the user can sit in front of a single TUI dashboard and answer prompts coming from any Claude in any repo.

**Architecture:**
- Three node types: **hub** (one always-on process), **wrapper** (one per repo, wraps `claude` in a PTY), **client** (terminal TUI for v0.1).
- Hub speaks JSON-over-WebSocket to wrappers and clients. Hub also exposes an HTTP endpoint for Claude Code hooks (which fire synchronously via HTTP per Anthropic's hook docs).
- Wrapper passes stdin/stdout straight through to the user's terminal, so the wrapped `claude` feels identical to vanilla `claude`. The hub is an additive remote channel, not a replacement — if hub is unreachable, `claude` keeps working locally.
- All shared message shapes live in a single `proto/` package with **zod** schemas, validated on both sides.

**Tech Stack:**
- **TypeScript** end-to-end (wrapper + hub + terminal client).
- **Node.js 20+** (Windows native, uses ConPTY via `node-pty`).
- **npm workspaces** monorepo (no extra tooling beyond what ships with Node).
- **zod** for protocol schemas, shared via the `proto/` workspace.
- **ws** for WebSocket server/client. **express** for the hub's HTTP hook endpoint.
- **node-pty** for spawning `claude` in a real PTY (ConPTY on Windows).
- **ink** + **react** for the terminal client UI (React-style rendering for CLIs).
- **vitest** for tests. `tsx` for running TS directly without separate build.

**Background concepts the implementer may not know:**
- *zod*: TypeScript-first schema validation library. `z.object({ name: z.string() })` defines a schema; `.parse(data)` validates and returns a typed result. Schemas double as types via `z.infer<typeof Schema>`.
- *node-pty*: Spawns a child process attached to a pseudo-terminal. On Windows it uses ConPTY (Windows 10 1809+). It gives us a stream of bytes for stdout *and* lets us write to stdin as if a human were typing — including special keys like ESC (`\x1b`).
- *ink*: A React renderer for CLIs. Components render to ANSI in a terminal. Lets us build a reactive dashboard the same way we'd build a web UI.
- *Claude Code HTTP hooks*: Claude Code sends a POST request with a JSON body (containing `session_id`, `cwd`, `hook_event_name`, etc.) to a configured URL when certain events fire. Configured in `.claude/settings.local.json`. The two events Phase 1 needs are `Notification` (Claude wants user attention — permission prompts, idle nags) and `Stop` (Claude finished its turn).

**Scope of this plan:**
- **Phase 0** (Tasks 1–6): repo scaffold, monorepo wiring, protocol package with zod schemas.
- **Phase 1** (Tasks 7–24): working end-to-end demo of hub + one wrapper + terminal client. Hook fires → user sees prompt in TUI → user types reply → reply lands in `claude`'s stdin.

**Out of scope (deferred to later phases):**
- Web/PWA client (Phase 2)
- Voice via Pipecat (Phase 3)
- SQLite audit log (replaced with console logging in v0.1)
- Multi-user auth (single human assumption)
- Configurable ports / multiple hubs

---

## File structure

```
chorus/
├── package.json                 # root workspaces config + run scripts
├── tsconfig.base.json           # shared TS config
├── .gitignore
├── proto/
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts             # barrel re-export
│   │   ├── envelope.ts          # discriminated union helper
│   │   ├── wrapper.ts           # wrapper↔hub messages
│   │   ├── client.ts            # client↔hub messages
│   │   └── hook.ts              # Claude Code hook payload shape
│   └── tests/
│       ├── wrapper.test.ts
│       └── client.test.ts
├── hub/
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts             # CLI entry — starts server
│   │   ├── server.ts            # express + ws setup
│   │   ├── registry.ts          # wrapper & client registries
│   │   ├── orchestrator.ts      # priority queue + routing
│   │   └── hookHandler.ts       # POST /hook → orchestrator event
│   └── tests/
│       ├── registry.test.ts
│       ├── orchestrator.test.ts
│       └── server.test.ts       # integration: hook → ws delivery
├── wrapper/
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts             # CLI entry (parses --name, --repo, --hub)
│   │   ├── settings.ts          # .claude/settings.local.json mgmt
│   │   ├── ptyHost.ts           # spawn `claude` in PTY, passthrough IO
│   │   └── hubClient.ts         # WS to hub, reconnect, dispatch
│   └── tests/
│       ├── settings.test.ts
│       └── hubClient.test.ts
└── clients/
    └── term/
        ├── package.json
        ├── tsconfig.json
        ├── src/
        │   ├── index.ts         # CLI entry
        │   ├── app.tsx          # ink root component
        │   └── hubClient.ts     # WS to hub
        └── tests/
            └── app.test.tsx
```

**Why this split:**
- `proto/` is the contract — everything else depends on it, nothing depends on anything else through it. Forces us to define the protocol before we build endpoints that use it.
- `hub/` has four files because the hub has four responsibilities: HTTP serving, wrapper bookkeeping, queue logic, hook translation. Splitting them keeps each file small enough to reason about.
- `wrapper/` similarly splits the three concerns: PTY (subprocess management), settings file manipulation, hub websocket.
- `clients/term/` is one nested level deep because Phase 2 (`clients/web/`) and Phase 3 (`clients/voice/`) will be siblings.

---

## Task 1: Repo scaffold and root package

**Files:**
- Create: `package.json`
- Create: `tsconfig.base.json`
- Create: `.gitignore`
- Create: `README.md`

- [ ] **Step 1: Create root `.gitignore`**

```gitignore
node_modules/
dist/
*.log
.env
.env.local
.DS_Store
# vitest cache
.vitest/
# Claude Code's local settings - we install hooks here at runtime
# but never want to commit machine-specific paths
**/.claude/settings.local.json
```

- [ ] **Step 2: Create root `package.json`**

```json
{
  "name": "chorus",
  "version": "0.1.0",
  "private": true,
  "workspaces": [
    "proto",
    "hub",
    "wrapper",
    "clients/term"
  ],
  "scripts": {
    "build": "npm run build --workspaces --if-present",
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc -b proto hub wrapper clients/term",
    "hub": "tsx hub/src/index.ts",
    "wrapper": "tsx wrapper/src/index.ts",
    "tui": "tsx clients/term/src/index.ts"
  },
  "devDependencies": {
    "@types/node": "^20.12.0",
    "tsx": "^4.7.0",
    "typescript": "^5.4.0",
    "vitest": "^1.4.0"
  },
  "engines": {
    "node": ">=20.0.0"
  }
}
```

- [ ] **Step 3: Create root `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "declaration": true,
    "composite": true,
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "exclude": ["node_modules", "dist", "tests"]
}
```

- [ ] **Step 4: Create skeleton `README.md`**

```markdown
# chorus

Hands-free multi-Claude orchestration. One hub, many `claude` instances, any client.

Status: Phase 1 — terminal client only. See `docs/superpowers/plans/`.

## Quickstart (Windows)

```powershell
npm install
npm run hub          # in one terminal
npm run wrapper -- --name=test --repo=C:\path\to\some\repo   # in another, in a real repo
npm run tui          # in a third
```
```

- [ ] **Step 5: Run `npm install` and verify it succeeds**

Run: `npm install`
Expected: Installs without error. `node_modules/` and `package-lock.json` appear at the root.

- [ ] **Step 6: Commit**

```bash
git add .gitignore package.json package-lock.json tsconfig.base.json README.md
git commit -m "scaffold: monorepo root with npm workspaces"
```

---

## Task 2: Proto package skeleton

**Files:**
- Create: `proto/package.json`
- Create: `proto/tsconfig.json`
- Create: `proto/src/index.ts`

- [ ] **Step 1: Create `proto/package.json`**

```json
{
  "name": "@chorus/proto",
  "version": "0.1.0",
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "scripts": {
    "build": "tsc -b"
  },
  "dependencies": {
    "zod": "^3.22.4"
  }
}
```

- [ ] **Step 2: Create `proto/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "./src",
    "outDir": "./dist"
  },
  "include": ["src/**/*"]
}
```

- [ ] **Step 3: Create empty `proto/src/index.ts`**

```typescript
// Re-exports added by subsequent tasks.
export {};
```

- [ ] **Step 4: Run `npm install` from repo root to wire up the workspace**

Run: `npm install`
Expected: `zod` ends up in `proto/node_modules` (or hoisted to root). No errors.

- [ ] **Step 5: Verify typecheck passes**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 6: Commit**

```bash
git add proto/
git commit -m "proto: scaffold zod-based schema package"
```

---

## Task 3: Wrapper↔hub protocol schemas

**Files:**
- Create: `proto/src/wrapper.ts`
- Create: `proto/tests/wrapper.test.ts`
- Modify: `proto/src/index.ts`

- [ ] **Step 1: Write the failing test**

Create `proto/tests/wrapper.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import {
  WrapperToHubMessage,
  HubToWrapperMessage,
  RegisterMessage,
} from "../src/wrapper.js";

describe("wrapper protocol", () => {
  it("parses a valid register message", () => {
    const raw = {
      type: "register",
      name: "backend",
      repoPath: "C:\\repos\\backend",
      capabilities: ["text_input", "interrupt"],
    };
    const parsed = WrapperToHubMessage.parse(raw);
    expect(parsed.type).toBe("register");
    if (parsed.type === "register") {
      expect(parsed.name).toBe("backend");
    }
  });

  it("rejects a register message missing name", () => {
    const raw = { type: "register", repoPath: "C:\\x", capabilities: [] };
    expect(() => WrapperToHubMessage.parse(raw)).toThrow();
  });

  it("parses a status message", () => {
    const raw = { type: "status", state: "working", summary: "running tests" };
    const parsed = WrapperToHubMessage.parse(raw);
    expect(parsed.type).toBe("status");
  });

  it("parses an inject_input command from hub", () => {
    const raw = { type: "inject_input", forEvent: "ev_1", text: "yes" };
    const parsed = HubToWrapperMessage.parse(raw);
    expect(parsed.type).toBe("inject_input");
  });

  it("parses an interrupt command from hub", () => {
    const raw = { type: "interrupt" };
    const parsed = HubToWrapperMessage.parse(raw);
    expect(parsed.type).toBe("interrupt");
  });

  it("rejects unknown message type", () => {
    expect(() =>
      WrapperToHubMessage.parse({ type: "frobnicate" })
    ).toThrow();
  });

  it("RegisterMessage type can be inferred and built", () => {
    const msg: RegisterMessage = {
      type: "register",
      name: "x",
      repoPath: "/tmp",
      capabilities: [],
    };
    expect(msg.name).toBe("x");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run proto/tests/wrapper.test.ts`
Expected: FAIL — cannot import from `../src/wrapper.js` (file does not exist).

- [ ] **Step 3: Implement `proto/src/wrapper.ts`**

```typescript
import { z } from "zod";

export const Capability = z.enum(["text_input", "interrupt", "status"]);
export type Capability = z.infer<typeof Capability>;

export const WrapperState = z.enum([
  "starting",
  "working",
  "idle",
  "waiting_for_input",
  "finished",
]);
export type WrapperState = z.infer<typeof WrapperState>;

export const Priority = z.enum(["blocking", "normal", "muted"]);
export type Priority = z.infer<typeof Priority>;

// ──────────────────────────────────────────────────────────────────────────
// Wrapper → Hub  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const RegisterMessage = z.object({
  type: z.literal("register"),
  name: z.string().min(1),
  repoPath: z.string().min(1),
  capabilities: z.array(Capability),
});
export type RegisterMessage = z.infer<typeof RegisterMessage>;

export const StatusMessage = z.object({
  type: z.literal("status"),
  state: WrapperState,
  summary: z.string().optional(),
});
export type StatusMessage = z.infer<typeof StatusMessage>;

export const WrapperToHubMessage = z.discriminatedUnion("type", [
  RegisterMessage,
  StatusMessage,
]);
export type WrapperToHubMessage = z.infer<typeof WrapperToHubMessage>;

// ──────────────────────────────────────────────────────────────────────────
// Hub → Wrapper  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const InjectInputMessage = z.object({
  type: z.literal("inject_input"),
  forEvent: z.string(),
  text: z.string(),
});
export type InjectInputMessage = z.infer<typeof InjectInputMessage>;

export const InterruptMessage = z.object({
  type: z.literal("interrupt"),
});
export type InterruptMessage = z.infer<typeof InterruptMessage>;

export const SetPriorityMessage = z.object({
  type: z.literal("set_priority"),
  priority: Priority,
});
export type SetPriorityMessage = z.infer<typeof SetPriorityMessage>;

export const HubToWrapperMessage = z.discriminatedUnion("type", [
  InjectInputMessage,
  InterruptMessage,
  SetPriorityMessage,
]);
export type HubToWrapperMessage = z.infer<typeof HubToWrapperMessage>;
```

- [ ] **Step 4: Re-export from `proto/src/index.ts`**

Replace the contents of `proto/src/index.ts`:

```typescript
export * from "./wrapper.js";
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run proto/tests/wrapper.test.ts`
Expected: All 7 tests pass.

- [ ] **Step 6: Commit**

```bash
git add proto/src/ proto/tests/
git commit -m "proto: wrapper↔hub message schemas"
```

---

## Task 4: Client↔hub protocol schemas

**Files:**
- Create: `proto/src/client.ts`
- Create: `proto/tests/client.test.ts`
- Modify: `proto/src/index.ts`

- [ ] **Step 1: Write the failing test**

Create `proto/tests/client.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import {
  ClientToHubMessage,
  HubToClientMessage,
  AttentionRequest,
} from "../src/client.js";

describe("client protocol", () => {
  it("parses client register", () => {
    const raw = {
      type: "register",
      modalities: ["text"],
      transport: "websocket",
    };
    const parsed = ClientToHubMessage.parse(raw);
    expect(parsed.type).toBe("register");
  });

  it("parses user_response with text", () => {
    const raw = {
      type: "user_response",
      wrapper: "backend",
      eventId: "ev_1",
      text: "yes go ahead",
    };
    const parsed = ClientToHubMessage.parse(raw);
    expect(parsed.type).toBe("user_response");
  });

  it("parses accept_attention", () => {
    const raw = { type: "accept_attention", wrapper: "backend", eventId: "ev_1" };
    const parsed = ClientToHubMessage.parse(raw);
    expect(parsed.type).toBe("accept_attention");
  });

  it("parses attention_request from hub", () => {
    const raw = {
      type: "attention_request",
      wrapper: "backend",
      eventId: "ev_1",
      message: "Allow Bash(git push)?",
      priority: "blocking",
    };
    const parsed = HubToClientMessage.parse(raw);
    expect(parsed.type).toBe("attention_request");
  });

  it("parses queue_update from hub", () => {
    const raw = {
      type: "queue_update",
      wrappers: [
        { name: "backend", state: "waiting_for_input", summary: "perm" },
        { name: "frontend", state: "working", summary: "tests" },
      ],
    };
    const parsed = HubToClientMessage.parse(raw);
    expect(parsed.type).toBe("queue_update");
  });

  it("AttentionRequest type usable as a TS type", () => {
    const r: AttentionRequest = {
      type: "attention_request",
      wrapper: "x",
      eventId: "ev_1",
      message: "hi",
      priority: "normal",
    };
    expect(r.wrapper).toBe("x");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run proto/tests/client.test.ts`
Expected: FAIL — `../src/client.js` does not exist.

- [ ] **Step 3: Implement `proto/src/client.ts`**

```typescript
import { z } from "zod";
import { Priority, WrapperState } from "./wrapper.js";

export const Modality = z.enum(["text", "audio_in", "audio_out"]);
export type Modality = z.infer<typeof Modality>;

// ──────────────────────────────────────────────────────────────────────────
// Client → Hub  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const ClientRegisterMessage = z.object({
  type: z.literal("register"),
  modalities: z.array(Modality),
  transport: z.enum(["websocket", "webrtc"]),
});
export type ClientRegisterMessage = z.infer<typeof ClientRegisterMessage>;

export const AcceptAttentionMessage = z.object({
  type: z.literal("accept_attention"),
  wrapper: z.string(),
  eventId: z.string(),
});
export type AcceptAttentionMessage = z.infer<typeof AcceptAttentionMessage>;

export const UserResponseMessage = z.object({
  type: z.literal("user_response"),
  wrapper: z.string(),
  eventId: z.string(),
  text: z.string(),
});
export type UserResponseMessage = z.infer<typeof UserResponseMessage>;

export const ClientToHubMessage = z.discriminatedUnion("type", [
  ClientRegisterMessage,
  AcceptAttentionMessage,
  UserResponseMessage,
]);
export type ClientToHubMessage = z.infer<typeof ClientToHubMessage>;

// ──────────────────────────────────────────────────────────────────────────
// Hub → Client  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const AttentionRequest = z.object({
  type: z.literal("attention_request"),
  wrapper: z.string(),
  eventId: z.string(),
  message: z.string(),
  priority: Priority,
});
export type AttentionRequest = z.infer<typeof AttentionRequest>;

export const WrapperSnapshot = z.object({
  name: z.string(),
  state: WrapperState,
  summary: z.string().optional(),
});
export type WrapperSnapshot = z.infer<typeof WrapperSnapshot>;

export const QueueUpdate = z.object({
  type: z.literal("queue_update"),
  wrappers: z.array(WrapperSnapshot),
});
export type QueueUpdate = z.infer<typeof QueueUpdate>;

export const HubToClientMessage = z.discriminatedUnion("type", [
  AttentionRequest,
  QueueUpdate,
]);
export type HubToClientMessage = z.infer<typeof HubToClientMessage>;
```

- [ ] **Step 4: Update `proto/src/index.ts`**

```typescript
export * from "./wrapper.js";
export * from "./client.js";
```

- [ ] **Step 5: Run all proto tests**

Run: `npx vitest run proto/`
Expected: All tests pass (wrapper + client suites).

- [ ] **Step 6: Commit**

```bash
git add proto/src/ proto/tests/
git commit -m "proto: client↔hub message schemas"
```

---

## Task 5: Claude Code hook payload schema

**Files:**
- Create: `proto/src/hook.ts`
- Modify: `proto/src/index.ts`

- [ ] **Step 1: Implement `proto/src/hook.ts`**

This schema models the JSON payload Claude Code POSTs to an HTTP hook URL. Field names from Anthropic's hook docs.

```typescript
import { z } from "zod";

// Subset of hook events we care about in Phase 1.
export const HookEventName = z.enum([
  "Notification",
  "Stop",
  "PermissionRequest",
  "PostToolUseFailure",
]);
export type HookEventName = z.infer<typeof HookEventName>;

// Common envelope sent to every HTTP hook by Claude Code.
// Additional event-specific fields exist; we keep this permissive with passthrough.
export const HookPayload = z
  .object({
    session_id: z.string(),
    transcript_path: z.string().optional(),
    cwd: z.string().optional(),
    hook_event_name: HookEventName,
    message: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
  })
  .passthrough();
export type HookPayload = z.infer<typeof HookPayload>;
```

- [ ] **Step 2: Update `proto/src/index.ts`**

```typescript
export * from "./wrapper.js";
export * from "./client.js";
export * from "./hook.js";
```

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 4: Commit**

```bash
git add proto/src/
git commit -m "proto: Claude Code hook payload schema"
```

---

## Task 6: Hub package scaffold

**Files:**
- Create: `hub/package.json`
- Create: `hub/tsconfig.json`
- Create: `hub/src/index.ts`

- [ ] **Step 1: Create `hub/package.json`**

```json
{
  "name": "@chorus/hub",
  "version": "0.1.0",
  "type": "module",
  "main": "./src/index.ts",
  "bin": {
    "chorus-hub": "./src/index.ts"
  },
  "scripts": {
    "build": "tsc -b",
    "start": "tsx src/index.ts"
  },
  "dependencies": {
    "@chorus/proto": "*",
    "express": "^4.19.0",
    "ws": "^8.16.0",
    "zod": "^3.22.4"
  },
  "devDependencies": {
    "@types/express": "^4.17.21",
    "@types/ws": "^8.5.10"
  }
}
```

- [ ] **Step 2: Create `hub/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "./src",
    "outDir": "./dist"
  },
  "include": ["src/**/*"],
  "references": [{ "path": "../proto" }]
}
```

- [ ] **Step 3: Create placeholder `hub/src/index.ts`**

```typescript
console.log("chorus-hub stub (port wiring comes in Task 7)");
```

- [ ] **Step 4: Install deps**

Run: `npm install`
Expected: express, ws, and their @types end up under `node_modules`.

- [ ] **Step 5: Run the stub**

Run: `npm run hub`
Expected: Prints `chorus-hub stub (port wiring comes in Task 7)` and exits.

- [ ] **Step 6: Commit**

```bash
git add hub/
git commit -m "hub: scaffold package"
```

---

## Task 7: Hub HTTP + WebSocket server

**Files:**
- Create: `hub/src/server.ts`
- Modify: `hub/src/index.ts`
- Create: `hub/tests/server.test.ts`

This task gets the server *listening* and accepting WS upgrades. It doesn't yet do anything useful with the connections — that's Task 8 and beyond.

- [ ] **Step 1: Write the failing test**

Create `hub/tests/server.test.ts`:

```typescript
import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { createHubServer, type HubServer } from "../src/server.js";

describe("hub server", () => {
  let server: HubServer | undefined;

  afterEach(async () => {
    if (server) await server.close();
    server = undefined;
  });

  it("listens on the configured port and responds to /health", async () => {
    server = await createHubServer({ port: 0 });
    const url = `http://127.0.0.1:${server.port}/health`;
    const res = await fetch(url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
  });

  it("accepts a websocket connection on /wrapper", async () => {
    server = await createHubServer({ port: 0 });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/wrapper`);
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    ws.close();
  });

  it("accepts a websocket connection on /client", async () => {
    server = await createHubServer({ port: 0 });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/client`);
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => resolve());
      ws.on("error", reject);
    });
    ws.close();
  });

  it("rejects websocket on unknown path", async () => {
    server = await createHubServer({ port: 0 });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/bogus`);
    await new Promise<void>((resolve) => {
      ws.on("error", () => resolve());
      ws.on("unexpected-response", () => resolve());
    });
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run hub/tests/server.test.ts`
Expected: FAIL — `../src/server.js` does not exist.

- [ ] **Step 3: Implement `hub/src/server.ts`**

```typescript
import http from "node:http";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";

export interface HubServerOptions {
  port: number;
  onWrapperSocket?: (ws: WebSocket) => void;
  onClientSocket?: (ws: WebSocket) => void;
  onHookRequest?: (
    wrapperName: string,
    payload: unknown
  ) => Promise<void> | void;
}

export interface HubServer {
  port: number;
  close: () => Promise<void>;
}

export async function createHubServer(
  opts: HubServerOptions
): Promise<HubServer> {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/hook", async (req, res) => {
    const wrapperName = req.header("X-Wrapper-Name");
    if (!wrapperName) {
      res.status(400).json({ error: "missing X-Wrapper-Name header" });
      return;
    }
    try {
      await opts.onHookRequest?.(wrapperName, req.body);
    } catch (err) {
      console.error("hook handler error", err);
    }
    // Always 200; we never want to block claude on our processing.
    res.status(200).json({ continue: true });
  });

  const httpServer = http.createServer(app);
  const wrapperWss = new WebSocketServer({ noServer: true });
  const clientWss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = req.url ?? "";
    if (url.startsWith("/wrapper")) {
      wrapperWss.handleUpgrade(req, socket, head, (ws) => {
        wrapperWss.emit("connection", ws, req);
        opts.onWrapperSocket?.(ws);
      });
    } else if (url.startsWith("/client")) {
      clientWss.handleUpgrade(req, socket, head, (ws) => {
        clientWss.emit("connection", ws, req);
        opts.onClientSocket?.(ws);
      });
    } else {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => httpServer.listen(opts.port, resolve));
  const addr = httpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;

  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        wrapperWss.close();
        clientWss.close();
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
```

- [ ] **Step 4: Wire `hub/src/index.ts` to actually start the server**

Replace `hub/src/index.ts`:

```typescript
import { createHubServer } from "./server.js";

const PORT = Number(process.env.CHORUS_HUB_PORT ?? 7681);

const server = await createHubServer({
  port: PORT,
  onWrapperSocket: (ws) => {
    console.log("[hub] wrapper connected");
    ws.on("close", () => console.log("[hub] wrapper disconnected"));
  },
  onClientSocket: (ws) => {
    console.log("[hub] client connected");
    ws.on("close", () => console.log("[hub] client disconnected"));
  },
  onHookRequest: (name, payload) => {
    console.log("[hub] hook from", name, payload);
  },
});

console.log(`chorus-hub listening on http://127.0.0.1:${server.port}`);
```

- [ ] **Step 5: Run tests**

Run: `npx vitest run hub/tests/server.test.ts`
Expected: All 4 tests pass.

- [ ] **Step 6: Manually start the hub and curl it**

In one PowerShell window:
```powershell
npm run hub
```
In another:
```powershell
curl http://127.0.0.1:7681/health
```
Expected: `{"ok":true}`. Then Ctrl-C the hub.

- [ ] **Step 7: Commit**

```bash
git add hub/src/ hub/tests/
git commit -m "hub: HTTP + WS server skeleton"
```

---

## Task 8: Wrapper and client registries

**Files:**
- Create: `hub/src/registry.ts`
- Create: `hub/tests/registry.test.ts`

The registries are pure in-memory tables. Each wrapper has a name, state, repo path, and an attached WebSocket. Each client has an id and a WebSocket. The orchestrator (Task 9) uses both.

- [ ] **Step 1: Write the failing test**

Create `hub/tests/registry.test.ts`:

```typescript
import { describe, it, expect, vi } from "vitest";
import { WrapperRegistry, ClientRegistry } from "../src/registry.js";

describe("WrapperRegistry", () => {
  it("registers a wrapper and snapshots it", () => {
    const reg = new WrapperRegistry();
    const fakeSocket = { send: vi.fn(), close: vi.fn() } as any;
    reg.register({
      name: "backend",
      repoPath: "/repos/backend",
      capabilities: ["text_input"],
      socket: fakeSocket,
    });
    const snap = reg.snapshot();
    expect(snap).toHaveLength(1);
    expect(snap[0]).toMatchObject({
      name: "backend",
      state: "starting",
    });
  });

  it("updates state", () => {
    const reg = new WrapperRegistry();
    reg.register({
      name: "backend",
      repoPath: "/x",
      capabilities: [],
      socket: { send: vi.fn(), close: vi.fn() } as any,
    });
    reg.updateState("backend", "working", "running tests");
    const snap = reg.snapshot();
    expect(snap[0]).toMatchObject({ state: "working", summary: "running tests" });
  });

  it("removes a wrapper", () => {
    const reg = new WrapperRegistry();
    reg.register({
      name: "backend",
      repoPath: "/x",
      capabilities: [],
      socket: { send: vi.fn(), close: vi.fn() } as any,
    });
    reg.remove("backend");
    expect(reg.snapshot()).toHaveLength(0);
  });

  it("looks up by name", () => {
    const reg = new WrapperRegistry();
    const socket = { send: vi.fn(), close: vi.fn() } as any;
    reg.register({
      name: "backend",
      repoPath: "/x",
      capabilities: [],
      socket,
    });
    const w = reg.get("backend");
    expect(w?.socket).toBe(socket);
  });

  it("replaces a wrapper if same name re-registers (closes old socket)", () => {
    const reg = new WrapperRegistry();
    const oldSocket = { send: vi.fn(), close: vi.fn() } as any;
    const newSocket = { send: vi.fn(), close: vi.fn() } as any;
    reg.register({
      name: "backend",
      repoPath: "/x",
      capabilities: [],
      socket: oldSocket,
    });
    reg.register({
      name: "backend",
      repoPath: "/x",
      capabilities: [],
      socket: newSocket,
    });
    expect(oldSocket.close).toHaveBeenCalled();
    expect(reg.get("backend")?.socket).toBe(newSocket);
  });
});

describe("ClientRegistry", () => {
  it("adds and removes clients, returning an id", () => {
    const reg = new ClientRegistry();
    const socket = { send: vi.fn(), close: vi.fn() } as any;
    const id = reg.add(socket);
    expect(reg.list()).toHaveLength(1);
    reg.remove(id);
    expect(reg.list()).toHaveLength(0);
  });

  it("broadcasts to all clients", () => {
    const reg = new ClientRegistry();
    const s1 = { send: vi.fn(), close: vi.fn() } as any;
    const s2 = { send: vi.fn(), close: vi.fn() } as any;
    reg.add(s1);
    reg.add(s2);
    reg.broadcast("hello");
    expect(s1.send).toHaveBeenCalledWith("hello");
    expect(s2.send).toHaveBeenCalledWith("hello");
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run hub/tests/registry.test.ts`
Expected: FAIL — `../src/registry.js` does not exist.

- [ ] **Step 3: Implement `hub/src/registry.ts`**

```typescript
import type { WebSocket } from "ws";
import type {
  Capability,
  WrapperState,
  WrapperSnapshot,
} from "@chorus/proto";

export interface WrapperRecord {
  name: string;
  repoPath: string;
  capabilities: Capability[];
  state: WrapperState;
  summary?: string;
  socket: WebSocket;
}

export class WrapperRegistry {
  private wrappers = new Map<string, WrapperRecord>();

  register(input: {
    name: string;
    repoPath: string;
    capabilities: Capability[];
    socket: WebSocket;
  }): void {
    const existing = this.wrappers.get(input.name);
    if (existing) {
      existing.socket.close();
    }
    this.wrappers.set(input.name, {
      ...input,
      state: "starting",
    });
  }

  updateState(name: string, state: WrapperState, summary?: string): void {
    const w = this.wrappers.get(name);
    if (!w) return;
    w.state = state;
    w.summary = summary;
  }

  remove(name: string): void {
    this.wrappers.delete(name);
  }

  get(name: string): WrapperRecord | undefined {
    return this.wrappers.get(name);
  }

  snapshot(): WrapperSnapshot[] {
    return [...this.wrappers.values()].map((w) => ({
      name: w.name,
      state: w.state,
      summary: w.summary,
    }));
  }
}

export interface ClientRecord {
  id: string;
  socket: WebSocket;
}

export class ClientRegistry {
  private clients = new Map<string, ClientRecord>();
  private nextId = 1;

  add(socket: WebSocket): string {
    const id = `c_${this.nextId++}`;
    this.clients.set(id, { id, socket });
    return id;
  }

  remove(id: string): void {
    this.clients.delete(id);
  }

  list(): ClientRecord[] {
    return [...this.clients.values()];
  }

  broadcast(message: string): void {
    for (const c of this.clients.values()) {
      try {
        c.socket.send(message);
      } catch {
        // ignore — the next IO will discover the dead socket
      }
    }
  }
}
```

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run hub/tests/registry.test.ts`
Expected: All tests pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/registry.ts hub/tests/registry.test.ts
git commit -m "hub: wrapper and client registries"
```

---

## Task 9: Orchestrator (event queue + routing)

**Files:**
- Create: `hub/src/orchestrator.ts`
- Create: `hub/tests/orchestrator.test.ts`

The orchestrator owns the priority queue of pending attention requests and decides who to deliver to. Phase 1 logic is simple: when an event arrives, broadcast an `attention_request` to all connected clients (we only support one client for now anyway). When any client sends a `user_response`, look up the wrapper and forward it as an `inject_input`.

- [ ] **Step 1: Write the failing test**

Create `hub/tests/orchestrator.test.ts`:

```typescript
import { describe, it, expect, vi } from "vitest";
import { Orchestrator } from "../src/orchestrator.js";
import { WrapperRegistry, ClientRegistry } from "../src/registry.js";

function makeFakeSocket() {
  const sent: string[] = [];
  return {
    socket: { send: (s: string) => sent.push(s), close: vi.fn() } as any,
    sent,
  };
}

describe("Orchestrator", () => {
  it("enqueues a needs_input event and notifies clients", () => {
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);

    const wrapperSocket = makeFakeSocket();
    wrappers.register({
      name: "backend",
      repoPath: "/x",
      capabilities: ["text_input"],
      socket: wrapperSocket.socket,
    });
    const clientSocket = makeFakeSocket();
    clients.add(clientSocket.socket);

    const eventId = orch.enqueueAttentionRequest({
      wrapper: "backend",
      message: "Allow Bash(git push)?",
      priority: "blocking",
    });

    expect(eventId).toMatch(/^ev_/);
    const lastMsg = clientSocket.sent.at(-1);
    expect(lastMsg).toBeDefined();
    const parsed = JSON.parse(lastMsg!);
    expect(parsed.type).toBe("attention_request");
    expect(parsed.wrapper).toBe("backend");
    expect(parsed.priority).toBe("blocking");
  });

  it("orders blocking before normal", () => {
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);

    wrappers.register({
      name: "a",
      repoPath: "/x",
      capabilities: [],
      socket: makeFakeSocket().socket,
    });

    const id1 = orch.enqueueAttentionRequest({
      wrapper: "a",
      message: "normal-1",
      priority: "normal",
    });
    const id2 = orch.enqueueAttentionRequest({
      wrapper: "a",
      message: "blocking-1",
      priority: "blocking",
    });

    const next = orch.peek();
    expect(next?.eventId).toBe(id2);
    expect(next?.message).toBe("blocking-1");
  });

  it("FIFO within same priority", () => {
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);
    wrappers.register({
      name: "a",
      repoPath: "/x",
      capabilities: [],
      socket: makeFakeSocket().socket,
    });
    const first = orch.enqueueAttentionRequest({
      wrapper: "a",
      message: "1",
      priority: "normal",
    });
    orch.enqueueAttentionRequest({
      wrapper: "a",
      message: "2",
      priority: "normal",
    });
    expect(orch.peek()?.eventId).toBe(first);
  });

  it("routing a user_response sends inject_input to the named wrapper", () => {
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);
    const wsocket = makeFakeSocket();
    wrappers.register({
      name: "backend",
      repoPath: "/x",
      capabilities: ["text_input"],
      socket: wsocket.socket,
    });
    const eventId = orch.enqueueAttentionRequest({
      wrapper: "backend",
      message: "permission?",
      priority: "blocking",
    });

    orch.routeUserResponse({
      wrapper: "backend",
      eventId,
      text: "yes, do it",
    });

    const lastSent = wsocket.sent.at(-1);
    expect(lastSent).toBeDefined();
    const parsed = JSON.parse(lastSent!);
    expect(parsed).toEqual({
      type: "inject_input",
      forEvent: eventId,
      text: "yes, do it",
    });
    // event removed from queue
    expect(orch.peek()).toBeUndefined();
  });

  it("user_response for unknown event is a no-op (does not throw)", () => {
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);
    expect(() =>
      orch.routeUserResponse({
        wrapper: "ghost",
        eventId: "ev_nope",
        text: "hi",
      })
    ).not.toThrow();
  });
});
```

- [ ] **Step 2: Run it — should fail (file missing)**

Run: `npx vitest run hub/tests/orchestrator.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `hub/src/orchestrator.ts`**

```typescript
import type {
  Priority,
  AttentionRequest,
  InjectInputMessage,
} from "@chorus/proto";
import { WrapperRegistry, ClientRegistry } from "./registry.js";

interface QueuedEvent {
  eventId: string;
  wrapper: string;
  message: string;
  priority: Priority;
  enqueuedAt: number;
}

const PRIORITY_RANK: Record<Priority, number> = {
  blocking: 0,
  normal: 1,
  muted: 2,
};

export class Orchestrator {
  private queue: QueuedEvent[] = [];
  private nextId = 1;

  constructor(
    private wrappers: WrapperRegistry,
    private clients: ClientRegistry
  ) {}

  enqueueAttentionRequest(input: {
    wrapper: string;
    message: string;
    priority: Priority;
  }): string {
    const eventId = `ev_${this.nextId++}`;
    this.queue.push({
      eventId,
      wrapper: input.wrapper,
      message: input.message,
      priority: input.priority,
      enqueuedAt: Date.now(),
    });
    this.sortQueue();

    const req: AttentionRequest = {
      type: "attention_request",
      wrapper: input.wrapper,
      eventId,
      message: input.message,
      priority: input.priority,
    };
    this.clients.broadcast(JSON.stringify(req));
    return eventId;
  }

  peek(): QueuedEvent | undefined {
    return this.queue[0];
  }

  routeUserResponse(input: {
    wrapper: string;
    eventId: string;
    text: string;
  }): void {
    const idx = this.queue.findIndex(
      (q) => q.eventId === input.eventId && q.wrapper === input.wrapper
    );
    if (idx < 0) return; // unknown — silently drop
    this.queue.splice(idx, 1);

    const wrapper = this.wrappers.get(input.wrapper);
    if (!wrapper) return;
    const msg: InjectInputMessage = {
      type: "inject_input",
      forEvent: input.eventId,
      text: input.text,
    };
    try {
      wrapper.socket.send(JSON.stringify(msg));
    } catch {
      // socket gone — wrapper will reconnect or user retries
    }
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => {
      const r = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (r !== 0) return r;
      return a.enqueuedAt - b.enqueuedAt;
    });
  }
}
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run hub/tests/orchestrator.test.ts`
Expected: All 5 tests pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/orchestrator.ts hub/tests/orchestrator.test.ts
git commit -m "hub: orchestrator priority queue + routing"
```

---

## Task 10: Hook handler — translate Claude hook payloads into events

**Files:**
- Create: `hub/src/hookHandler.ts`
- Create: `hub/tests/hookHandler.test.ts`

When a Claude hook fires, the hub receives a JSON POST. We need to map that to an attention request. Mapping for Phase 1:
- `Notification` → priority `normal`, message = payload `message` field.
- `PermissionRequest` → priority `blocking`, message = payload `message` field.
- `Stop` → not an attention request; it's a state update (`finished`). We log it but don't enqueue.

- [ ] **Step 1: Write the failing test**

Create `hub/tests/hookHandler.test.ts`:

```typescript
import { describe, it, expect, vi } from "vitest";
import { handleHook } from "../src/hookHandler.js";
import { Orchestrator } from "../src/orchestrator.js";
import { WrapperRegistry, ClientRegistry } from "../src/registry.js";

function setup() {
  const wrappers = new WrapperRegistry();
  const clients = new ClientRegistry();
  const orch = new Orchestrator(wrappers, clients);
  wrappers.register({
    name: "backend",
    repoPath: "/x",
    capabilities: [],
    socket: { send: vi.fn(), close: vi.fn() } as any,
  });
  return { wrappers, clients, orch };
}

describe("handleHook", () => {
  it("turns Notification into a normal-priority event", () => {
    const { wrappers, orch } = setup();
    const spy = vi.spyOn(orch, "enqueueAttentionRequest");
    handleHook("backend", {
      session_id: "s1",
      hook_event_name: "Notification",
      message: "Claude is waiting on you",
    }, { wrappers, orch });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        wrapper: "backend",
        message: "Claude is waiting on you",
        priority: "normal",
      })
    );
  });

  it("turns PermissionRequest into a blocking-priority event", () => {
    const { wrappers, orch } = setup();
    const spy = vi.spyOn(orch, "enqueueAttentionRequest");
    handleHook("backend", {
      session_id: "s1",
      hook_event_name: "PermissionRequest",
      message: "Allow Bash(git push)?",
    }, { wrappers, orch });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "blocking" })
    );
  });

  it("ignores Stop (updates state, does not enqueue)", () => {
    const { wrappers, orch } = setup();
    const spy = vi.spyOn(orch, "enqueueAttentionRequest");
    handleHook("backend", {
      session_id: "s1",
      hook_event_name: "Stop",
    }, { wrappers, orch });
    expect(spy).not.toHaveBeenCalled();
    expect(wrappers.get("backend")?.state).toBe("finished");
  });

  it("does nothing if wrapper is not registered", () => {
    const { wrappers, orch } = setup();
    wrappers.remove("backend");
    expect(() =>
      handleHook("backend", {
        session_id: "s",
        hook_event_name: "Notification",
        message: "x",
      }, { wrappers, orch })
    ).not.toThrow();
  });

  it("silently ignores malformed payloads", () => {
    const { wrappers, orch } = setup();
    expect(() =>
      handleHook("backend", { not: "a hook payload" }, { wrappers, orch })
    ).not.toThrow();
  });
});
```

- [ ] **Step 2: Run it — should fail**

Run: `npx vitest run hub/tests/hookHandler.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `hub/src/hookHandler.ts`**

```typescript
import { HookPayload } from "@chorus/proto";
import type { WrapperRegistry } from "./registry.js";
import type { Orchestrator } from "./orchestrator.js";

interface HookContext {
  wrappers: WrapperRegistry;
  orch: Orchestrator;
}

export function handleHook(
  wrapperName: string,
  rawPayload: unknown,
  ctx: HookContext
): void {
  const parseResult = HookPayload.safeParse(rawPayload);
  if (!parseResult.success) {
    console.warn(
      `[hub] malformed hook payload from ${wrapperName}`,
      parseResult.error.issues
    );
    return;
  }
  const payload = parseResult.data;
  if (!ctx.wrappers.get(wrapperName)) {
    console.warn(`[hub] hook for unregistered wrapper ${wrapperName}`);
    return;
  }

  switch (payload.hook_event_name) {
    case "Notification":
      ctx.orch.enqueueAttentionRequest({
        wrapper: wrapperName,
        message: payload.message ?? "Claude needs input",
        priority: "normal",
      });
      ctx.wrappers.updateState(wrapperName, "waiting_for_input", payload.message);
      return;
    case "PermissionRequest":
      ctx.orch.enqueueAttentionRequest({
        wrapper: wrapperName,
        message: payload.message ?? "permission requested",
        priority: "blocking",
      });
      ctx.wrappers.updateState(wrapperName, "waiting_for_input", payload.message);
      return;
    case "Stop":
      ctx.wrappers.updateState(wrapperName, "finished");
      return;
    case "PostToolUseFailure":
      // Track but don't enqueue; status only.
      ctx.wrappers.updateState(wrapperName, "working", "tool failure");
      return;
  }
}
```

- [ ] **Step 4: Run tests**

Run: `npx vitest run hub/tests/hookHandler.test.ts`
Expected: All 5 tests pass.

- [ ] **Step 5: Commit**

```bash
git add hub/src/hookHandler.ts hub/tests/hookHandler.test.ts
git commit -m "hub: hook payload → attention request"
```

---

## Task 11: Wire hub server to handlers

**Files:**
- Modify: `hub/src/index.ts`

Glue everything together: server callbacks invoke the registries / orchestrator / hook handler.

- [ ] **Step 1: Replace `hub/src/index.ts`**

```typescript
import {
  WrapperToHubMessage,
  ClientToHubMessage,
  type AttentionRequest,
} from "@chorus/proto";
import { createHubServer } from "./server.js";
import { WrapperRegistry, ClientRegistry } from "./registry.js";
import { Orchestrator } from "./orchestrator.js";
import { handleHook } from "./hookHandler.js";

const PORT = Number(process.env.CHORUS_HUB_PORT ?? 7681);

const wrappers = new WrapperRegistry();
const clients = new ClientRegistry();
const orch = new Orchestrator(wrappers, clients);

const server = await createHubServer({
  port: PORT,

  onWrapperSocket: (ws) => {
    let registeredName: string | undefined;
    ws.on("message", (data) => {
      const text = data.toString();
      let parsed;
      try {
        parsed = WrapperToHubMessage.parse(JSON.parse(text));
      } catch (err) {
        console.warn("[hub] bad wrapper message", text, err);
        return;
      }
      if (parsed.type === "register") {
        registeredName = parsed.name;
        wrappers.register({
          name: parsed.name,
          repoPath: parsed.repoPath,
          capabilities: parsed.capabilities,
          socket: ws,
        });
        console.log(`[hub] wrapper "${parsed.name}" registered`);
      } else if (parsed.type === "status") {
        if (registeredName) {
          wrappers.updateState(registeredName, parsed.state, parsed.summary);
        }
      }
    });
    ws.on("close", () => {
      if (registeredName) {
        wrappers.remove(registeredName);
        console.log(`[hub] wrapper "${registeredName}" disconnected`);
      }
    });
  },

  onClientSocket: (ws) => {
    const id = clients.add(ws);
    console.log(`[hub] client ${id} connected`);
    // Send initial snapshot so the TUI has something to render
    ws.send(
      JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
    );

    ws.on("message", (data) => {
      const text = data.toString();
      let parsed;
      try {
        parsed = ClientToHubMessage.parse(JSON.parse(text));
      } catch (err) {
        console.warn("[hub] bad client message", text, err);
        return;
      }
      if (parsed.type === "user_response") {
        orch.routeUserResponse({
          wrapper: parsed.wrapper,
          eventId: parsed.eventId,
          text: parsed.text,
        });
      }
      // accept_attention and register currently no-op in Phase 1
    });
    ws.on("close", () => {
      clients.remove(id);
      console.log(`[hub] client ${id} disconnected`);
    });
  },

  onHookRequest: (name, payload) => {
    handleHook(name, payload, { wrappers, orch });
    // Broadcast a fresh queue snapshot so TUI states stay live
    const snap = JSON.stringify({
      type: "queue_update",
      wrappers: wrappers.snapshot(),
    });
    clients.broadcast(snap);
  },
});

console.log(`chorus-hub listening on http://127.0.0.1:${server.port}`);

process.on("SIGINT", async () => {
  console.log("\n[hub] shutting down");
  await server.close();
  process.exit(0);
});
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 3: Run all hub tests**

Run: `npx vitest run hub/`
Expected: All hub tests pass.

- [ ] **Step 4: Manual smoke**

Start the hub: `npm run hub`
In another terminal, simulate a hook:
```powershell
curl -X POST http://127.0.0.1:7681/hook `
  -H "Content-Type: application/json" `
  -H "X-Wrapper-Name: backend" `
  -d '{"session_id":"s1","hook_event_name":"Notification","message":"hi"}'
```
Expected: hub logs `[hub] hook for unregistered wrapper backend` (because no wrapper has registered yet). That's correct behavior. Hub returns 200 and stays running. Ctrl-C to stop.

- [ ] **Step 5: Commit**

```bash
git add hub/src/index.ts
git commit -m "hub: wire server callbacks to registries and orchestrator"
```

---

## Task 12: Wrapper package scaffold

**Files:**
- Create: `wrapper/package.json`
- Create: `wrapper/tsconfig.json`
- Create: `wrapper/src/index.ts`

- [ ] **Step 1: Create `wrapper/package.json`**

```json
{
  "name": "@chorus/wrapper",
  "version": "0.1.0",
  "type": "module",
  "main": "./src/index.ts",
  "bin": {
    "chorus-wrapper": "./src/index.ts"
  },
  "scripts": {
    "build": "tsc -b",
    "start": "tsx src/index.ts"
  },
  "dependencies": {
    "@chorus/proto": "*",
    "node-pty": "^1.0.0",
    "ws": "^8.16.0",
    "zod": "^3.22.4"
  },
  "devDependencies": {
    "@types/ws": "^8.5.10"
  }
}
```

- [ ] **Step 2: Create `wrapper/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "./src",
    "outDir": "./dist"
  },
  "include": ["src/**/*"],
  "references": [{ "path": "../proto" }]
}
```

- [ ] **Step 3: Create placeholder `wrapper/src/index.ts`**

```typescript
console.log("chorus-wrapper stub — args:", process.argv.slice(2));
```

- [ ] **Step 4: Install — verify node-pty installs on Windows**

Run: `npm install`

Expected: `node-pty` installs successfully. **Possible failure:** node-pty needs prebuilt binaries; if it fails on Windows it'll print a message about needing VS Build Tools. In that case install them via `npm install --global windows-build-tools` or install Visual Studio Build Tools from Microsoft, then retry. (Newer Node versions ship with prebuilt binaries for node-pty, so this usually works out of the box.)

- [ ] **Step 5: Run the stub**

Run: `npm run wrapper -- --name=test`
Expected: prints `chorus-wrapper stub — args: [ '--name=test' ]`

- [ ] **Step 6: Commit**

```bash
git add wrapper/
git commit -m "wrapper: scaffold package"
```

---

## Task 13: Wrapper — `.claude/settings.local.json` management

**Files:**
- Create: `wrapper/src/settings.ts`
- Create: `wrapper/tests/settings.test.ts`

The wrapper needs to install (and not duplicate) HTTP hooks pointing at the hub. We do this idempotently: read the existing file, add our hooks if not already present, write back. We tag our entries with a sentinel field so we can detect duplicates.

- [ ] **Step 1: Write the failing test**

Create `wrapper/tests/settings.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { installChorusHooks, CHORUS_HOOK_MARKER } from "../src/settings.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-test-"));
});

describe("installChorusHooks", () => {
  it("creates .claude/settings.local.json if missing", () => {
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const file = path.join(tmpDir, ".claude", "settings.local.json");
    expect(fs.existsSync(file)).toBe(true);
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(config.hooks.Notification).toBeDefined();
    expect(config.hooks.Stop).toBeDefined();
  });

  it("preserves existing unrelated hooks", () => {
    const file = path.join(tmpDir, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "echo hi" }],
            },
          ],
        },
      })
    );
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(config.hooks.PreToolUse[0].hooks[0].command).toBe("echo hi");
    expect(config.hooks.Notification).toBeDefined();
  });

  it("is idempotent — second call does not add duplicate", () => {
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const config = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".claude", "settings.local.json"),
        "utf8"
      )
    );
    const chorusEntries = config.hooks.Notification.filter((entry: any) =>
      entry.hooks.some((h: any) => h._chorus === CHORUS_HOOK_MARKER)
    );
    expect(chorusEntries).toHaveLength(1);
  });

  it("includes X-Wrapper-Name header", () => {
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const config = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".claude", "settings.local.json"),
        "utf8"
      )
    );
    const hook = config.hooks.Notification[0].hooks[0];
    expect(hook.type).toBe("http");
    expect(hook.url).toBe("http://127.0.0.1:7681/hook");
    expect(hook.headers["X-Wrapper-Name"]).toBe("backend");
  });
});
```

- [ ] **Step 2: Run — should fail**

Run: `npx vitest run wrapper/tests/settings.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `wrapper/src/settings.ts`**

```typescript
import fs from "node:fs";
import path from "node:path";

export const CHORUS_HOOK_MARKER = "chorus-installed";

interface ChorusHookEntry {
  type: "http";
  url: string;
  headers: Record<string, string>;
  _chorus: typeof CHORUS_HOOK_MARKER;
}

interface SettingsShape {
  hooks?: Record<string, Array<{ matcher?: string; hooks: any[] }>>;
  [k: string]: unknown;
}

const HOOK_EVENTS = ["Notification", "Stop", "PermissionRequest"] as const;

export function installChorusHooks(opts: {
  repoPath: string;
  wrapperName: string;
  hubUrl: string;
}): void {
  const dir = path.join(opts.repoPath, ".claude");
  const file = path.join(dir, "settings.local.json");
  fs.mkdirSync(dir, { recursive: true });

  let config: SettingsShape = {};
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      config = {};
    }
  }

  config.hooks ??= {};

  const chorusEntry: ChorusHookEntry = {
    type: "http",
    url: opts.hubUrl,
    headers: { "X-Wrapper-Name": opts.wrapperName },
    _chorus: CHORUS_HOOK_MARKER,
  };

  for (const event of HOOK_EVENTS) {
    config.hooks[event] ??= [];
    const buckets = config.hooks[event];

    const alreadyHasChorus = buckets.some((bucket) =>
      bucket.hooks.some(
        (h: any) =>
          h?._chorus === CHORUS_HOOK_MARKER &&
          h?.headers?.["X-Wrapper-Name"] === opts.wrapperName
      )
    );
    if (alreadyHasChorus) continue;

    buckets.push({
      matcher: "*",
      hooks: [chorusEntry],
    });
  }

  fs.writeFileSync(file, JSON.stringify(config, null, 2));
}
```

- [ ] **Step 4: Run tests — should pass**

Run: `npx vitest run wrapper/tests/settings.test.ts`
Expected: All 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add wrapper/src/settings.ts wrapper/tests/settings.test.ts
git commit -m "wrapper: idempotent install of Claude Code HTTP hooks"
```

---

## Task 14: Wrapper — hub client (WS connection)

**Files:**
- Create: `wrapper/src/hubClient.ts`
- Create: `wrapper/tests/hubClient.test.ts`

The hub client maintains a WS connection, sends `register`, reconnects with backoff, and exposes a callback for incoming messages.

- [ ] **Step 1: Write the failing test**

Create `wrapper/tests/hubClient.test.ts`:

```typescript
import { describe, it, expect, afterEach, vi } from "vitest";
import { WebSocketServer, WebSocket } from "ws";
import { HubClient } from "../src/hubClient.js";

describe("HubClient", () => {
  let wss: WebSocketServer | undefined;
  let client: HubClient | undefined;

  afterEach(async () => {
    if (client) client.stop();
    if (wss) await new Promise<void>((r) => wss!.close(() => r()));
    client = undefined;
    wss = undefined;
  });

  function startServer(): Promise<{ port: number; received: string[] }> {
    return new Promise((resolve) => {
      const received: string[] = [];
      wss = new WebSocketServer({ port: 0 }, () => {
        const port = (wss!.address() as any).port;
        resolve({ port, received });
      });
      wss.on("connection", (ws) => {
        ws.on("message", (data) => received.push(data.toString()));
      });
    });
  }

  it("sends register on connect", async () => {
    const { port, received } = await startServer();
    client = new HubClient({
      hubUrl: `ws://127.0.0.1:${port}/wrapper`,
      wrapperName: "backend",
      repoPath: "/tmp/x",
      capabilities: ["text_input", "interrupt"],
    });
    client.start();
    await new Promise((r) => setTimeout(r, 100));
    expect(received).toHaveLength(1);
    const msg = JSON.parse(received[0]!);
    expect(msg).toMatchObject({
      type: "register",
      name: "backend",
      repoPath: "/tmp/x",
    });
  });

  it("invokes onMessage when hub sends a message", async () => {
    const { port } = await startServer();
    const onMessage = vi.fn();
    client = new HubClient({
      hubUrl: `ws://127.0.0.1:${port}/wrapper`,
      wrapperName: "backend",
      repoPath: "/tmp/x",
      capabilities: [],
      onMessage,
    });
    client.start();
    await new Promise((r) => setTimeout(r, 50));
    wss!.clients.forEach((ws) =>
      ws.send(
        JSON.stringify({ type: "inject_input", forEvent: "ev_1", text: "yes" })
      )
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(onMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "inject_input" })
    );
  });

  it("survives a failed initial connection (does not throw)", async () => {
    client = new HubClient({
      hubUrl: `ws://127.0.0.1:1/wrapper`, // unlikely to be listening
      wrapperName: "backend",
      repoPath: "/tmp/x",
      capabilities: [],
    });
    expect(() => client!.start()).not.toThrow();
    // Wait briefly to ensure no unhandled rejection.
    await new Promise((r) => setTimeout(r, 100));
  });
});
```

- [ ] **Step 2: Run — should fail**

Run: `npx vitest run wrapper/tests/hubClient.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `wrapper/src/hubClient.ts`**

```typescript
import WebSocket from "ws";
import {
  HubToWrapperMessage,
  type Capability,
  type HubToWrapperMessage as HubToWrapperMessageT,
} from "@chorus/proto";

export interface HubClientOptions {
  hubUrl: string;          // e.g. ws://127.0.0.1:7681/wrapper
  wrapperName: string;
  repoPath: string;
  capabilities: Capability[];
  onMessage?: (msg: HubToWrapperMessageT) => void;
  onStateChange?: (state: "connected" | "disconnected") => void;
}

export class HubClient {
  private ws?: WebSocket;
  private stopped = false;
  private reconnectDelayMs = 500;
  private readonly maxBackoffMs = 10_000;

  constructor(private opts: HubClientOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }

  private connect(): void {
    if (this.stopped) return;

    const ws = new WebSocket(this.opts.hubUrl);
    this.ws = ws;

    ws.on("open", () => {
      this.reconnectDelayMs = 500;
      this.opts.onStateChange?.("connected");
      ws.send(
        JSON.stringify({
          type: "register",
          name: this.opts.wrapperName,
          repoPath: this.opts.repoPath,
          capabilities: this.opts.capabilities,
        })
      );
    });

    ws.on("message", (data) => {
      try {
        const parsed = HubToWrapperMessage.parse(JSON.parse(data.toString()));
        this.opts.onMessage?.(parsed);
      } catch (err) {
        console.warn("[wrapper] bad message from hub", err);
      }
    });

    ws.on("close", () => {
      this.opts.onStateChange?.("disconnected");
      this.scheduleReconnect();
    });

    ws.on("error", () => {
      // 'error' is always followed by 'close'; let close drive reconnect.
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(
      this.reconnectDelayMs * 2,
      this.maxBackoffMs
    );
    setTimeout(() => this.connect(), delay);
  }
}
```

- [ ] **Step 4: Run tests — should pass**

Run: `npx vitest run wrapper/tests/hubClient.test.ts`
Expected: All 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add wrapper/src/hubClient.ts wrapper/tests/hubClient.test.ts
git commit -m "wrapper: hub WebSocket client with reconnect"
```

---

## Task 15: Wrapper — PTY host

**Files:**
- Create: `wrapper/src/ptyHost.ts`

The PTY host spawns `claude` in a pseudo-terminal and pipes stdin/stdout. Exposes methods for hub-driven actions: `writeInjectedInput(text)` and `interrupt()`.

This task does **not** unit-test the spawning behavior — node-pty + Windows ConPTY is awkward to mock cleanly, and a fake PTY would only test our wrapper around it. Smoke testing happens in Task 24.

- [ ] **Step 1: Implement `wrapper/src/ptyHost.ts`**

```typescript
import * as pty from "node-pty";
import os from "node:os";

export interface PtyHostOptions {
  command: string;             // e.g. "claude" or "claude.cmd"
  args?: string[];
  cwd: string;
  env?: Record<string, string>;
  /** Called when the child process exits. */
  onExit?: (code: number) => void;
}

export class PtyHost {
  private term: pty.IPty | undefined;

  constructor(private opts: PtyHostOptions) {}

  start(): void {
    const shell = this.opts.command;
    const args = this.opts.args ?? [];

    this.term = pty.spawn(shell, args, {
      name: "xterm-256color",
      cols: process.stdout.columns ?? 80,
      rows: process.stdout.rows ?? 30,
      cwd: this.opts.cwd,
      env: { ...process.env, ...(this.opts.env ?? {}) } as Record<
        string,
        string
      >,
    });

    // PTY → parent stdout
    this.term.onData((data) => process.stdout.write(data));

    // parent stdin → PTY
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on("data", (chunk) => this.term?.write(chunk.toString()));

    // Resize forwarding
    process.stdout.on("resize", () => {
      this.term?.resize(
        process.stdout.columns ?? 80,
        process.stdout.rows ?? 30
      );
    });

    this.term.onExit(({ exitCode }) => {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      this.opts.onExit?.(exitCode);
    });
  }

  /** Write text to the PTY's stdin, appending a newline so it submits like a typed line. */
  writeInjectedInput(text: string): void {
    if (!this.term) return;
    this.term.write(text);
    this.term.write(os.EOL); // CRLF on Windows, LF elsewhere — matches what a real keyboard would produce
  }

  /** Send ESC to interrupt Claude. */
  interrupt(): void {
    this.term?.write("\x1b");
  }

  stop(): void {
    this.term?.kill();
  }
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: No errors. (If node-pty's types complain about `cols`/`rows` being possibly undefined, the `?? 80` / `?? 30` guards already handle that.)

- [ ] **Step 3: Commit**

```bash
git add wrapper/src/ptyHost.ts
git commit -m "wrapper: PTY host (node-pty wrapper)"
```

---

## Task 16: Wrapper CLI entry

**Files:**
- Modify: `wrapper/src/index.ts`

Tie settings, hub client, and PTY host together. CLI flags: `--name`, `--repo` (defaults to cwd), `--hub` (defaults to `http://127.0.0.1:7681`), `--command` (defaults to `claude` or `claude.cmd` on Windows).

- [ ] **Step 1: Replace `wrapper/src/index.ts`**

```typescript
import path from "node:path";
import { installChorusHooks } from "./settings.js";
import { HubClient } from "./hubClient.js";
import { PtyHost } from "./ptyHost.js";

interface ParsedArgs {
  name: string;
  repo: string;
  hubHttp: string;          // for hook URL
  hubWs: string;            // for websocket URL
  command: string;
  args: string[];
}

function parseArgs(): ParsedArgs {
  const argv = process.argv.slice(2);
  let name: string | undefined;
  let repo: string | undefined;
  let hub = "http://127.0.0.1:7681";
  let command: string | undefined;
  const passthrough: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--name=")) name = a.slice("--name=".length);
    else if (a === "--name") name = argv[++i];
    else if (a.startsWith("--repo=")) repo = a.slice("--repo=".length);
    else if (a === "--repo") repo = argv[++i];
    else if (a.startsWith("--hub=")) hub = a.slice("--hub=".length);
    else if (a === "--hub") hub = argv[++i]!;
    else if (a.startsWith("--command=")) command = a.slice("--command=".length);
    else if (a === "--command") command = argv[++i];
    else passthrough.push(a);
  }

  if (!name) {
    console.error("Usage: chorus-wrapper --name=<name> [--repo=<path>] [--hub=<url>] [--command=<bin>] [-- ...claude args]");
    process.exit(2);
  }

  repo ??= process.cwd();
  // Default command per platform
  command ??= process.platform === "win32" ? "claude.cmd" : "claude";

  return {
    name,
    repo: path.resolve(repo),
    hubHttp: `${hub.replace(/\/$/, "")}/hook`,
    hubWs: `${hub.replace(/^http/, "ws").replace(/\/$/, "")}/wrapper`,
    command,
    args: passthrough,
  };
}

const cfg = parseArgs();

// Step 1: install hooks in target repo (idempotent)
try {
  installChorusHooks({
    repoPath: cfg.repo,
    wrapperName: cfg.name,
    hubUrl: cfg.hubHttp,
  });
} catch (err) {
  console.error("[wrapper] failed to install hooks", err);
  // Continue anyway — we degrade to a normal terminal.
}

// Step 2: start the hub client (non-blocking, retries forever)
const ptyHost = new PtyHost({
  command: cfg.command,
  args: cfg.args,
  cwd: cfg.repo,
  onExit: (code) => {
    hubClient.stop();
    process.exit(code);
  },
});

const hubClient = new HubClient({
  hubUrl: cfg.hubWs,
  wrapperName: cfg.name,
  repoPath: cfg.repo,
  capabilities: ["text_input", "interrupt"],
  onMessage: (msg) => {
    if (msg.type === "inject_input") {
      ptyHost.writeInjectedInput(msg.text);
    } else if (msg.type === "interrupt") {
      ptyHost.interrupt();
    }
    // set_priority: noop for now
  },
});
hubClient.start();

// Step 3: spawn claude in PTY and hand the terminal over
ptyHost.start();

process.on("SIGINT", () => {
  ptyHost.stop();
});
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 3: Verify CLI flag parsing**

Run: `npm run wrapper -- --name=test --repo=. --command=node -- -e "console.log('hi'); setTimeout(()=>process.exit(0), 500)"`

Expected: `hi` appears in the terminal, process exits cleanly. The hub client will print connection failures (because we haven't started the hub) and that is OK — fail toward the terminal still works.

(Note: with no hub running, you'll see WebSocket error logs every few seconds until the wrapped process exits. Ignore them for this smoke test.)

- [ ] **Step 4: Commit**

```bash
git add wrapper/src/index.ts
git commit -m "wrapper: CLI entry — wire settings, hub client, PTY host"
```

---

## Task 17: Terminal client scaffold

**Files:**
- Create: `clients/term/package.json`
- Create: `clients/term/tsconfig.json`
- Create: `clients/term/src/index.ts`

- [ ] **Step 1: Create `clients/term/package.json`**

```json
{
  "name": "@chorus/term",
  "version": "0.1.0",
  "type": "module",
  "main": "./src/index.ts",
  "bin": {
    "chorus-tui": "./src/index.ts"
  },
  "scripts": {
    "build": "tsc -b",
    "start": "tsx src/index.ts"
  },
  "dependencies": {
    "@chorus/proto": "*",
    "ink": "^5.0.0",
    "react": "^18.2.0",
    "ws": "^8.16.0",
    "zod": "^3.22.4"
  },
  "devDependencies": {
    "@types/react": "^18.2.0",
    "@types/ws": "^8.5.10",
    "ink-testing-library": "^4.0.0"
  }
}
```

- [ ] **Step 2: Create `clients/term/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "./src",
    "outDir": "./dist",
    "jsx": "react",
    "module": "ESNext",
    "moduleResolution": "Bundler"
  },
  "include": ["src/**/*"],
  "references": [{ "path": "../../proto" }]
}
```

- [ ] **Step 3: Create stub `clients/term/src/index.ts`**

```typescript
console.log("chorus-tui stub (UI comes in Task 18)");
```

- [ ] **Step 4: Install**

Run: `npm install`
Expected: ink, react, ink-testing-library install successfully.

- [ ] **Step 5: Run the stub**

Run: `npm run tui`
Expected: Prints stub message and exits.

- [ ] **Step 6: Commit**

```bash
git add clients/term/
git commit -m "term: scaffold ink-based terminal client"
```

---

## Task 18: Terminal client hub connection module

**Files:**
- Create: `clients/term/src/hubClient.ts`

A thin wrapper around `ws` that parses messages with the client protocol schemas and exposes callbacks. No tests for this file — it's a passthrough; we exercise it via the app tests in Task 19 and the smoke test in Task 24.

- [ ] **Step 1: Implement `clients/term/src/hubClient.ts`**

```typescript
import WebSocket from "ws";
import {
  HubToClientMessage,
  type HubToClientMessage as HubToClientMessageT,
  type ClientToHubMessage,
} from "@chorus/proto";

export interface TermHubClientOptions {
  hubUrl: string; // ws://127.0.0.1:7681/client
  onMessage: (msg: HubToClientMessageT) => void;
  onState: (state: "connected" | "disconnected") => void;
}

export class TermHubClient {
  private ws?: WebSocket;
  private stopped = false;
  private delay = 500;
  private readonly maxDelay = 5_000;

  constructor(private opts: TermHubClientOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }

  send(message: ClientToHubMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.opts.hubUrl);
    this.ws = ws;
    ws.on("open", () => {
      this.delay = 500;
      this.opts.onState("connected");
      this.send({
        type: "register",
        modalities: ["text"],
        transport: "websocket",
      });
    });
    ws.on("message", (data) => {
      try {
        const parsed = HubToClientMessage.parse(JSON.parse(data.toString()));
        this.opts.onMessage(parsed);
      } catch {
        // ignore malformed
      }
    });
    ws.on("close", () => {
      this.opts.onState("disconnected");
      if (this.stopped) return;
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, this.maxDelay);
    });
    ws.on("error", () => {
      // close will fire next
    });
  }
}
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 3: Commit**

```bash
git add clients/term/src/hubClient.ts
git commit -m "term: hub websocket client"
```

---

## Task 19: Terminal client UI (ink)

**Files:**
- Create: `clients/term/src/app.tsx`
- Create: `clients/term/tests/app.test.tsx`

The UI shows three things:
1. Connection status to hub.
2. List of registered wrappers and their states.
3. The current pending attention request (if any) with an input field to reply.

Number keys in Phase 1 are *not* needed — we only support one attention request at a time (queue head). The user just types and hits Enter to reply to the current top.

- [ ] **Step 1: Write the failing test**

Create `clients/term/tests/app.test.tsx`:

```typescript
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "ink-testing-library";
import { App } from "../src/app.js";
import type {
  HubToClientMessage,
  QueueUpdate,
  AttentionRequest,
} from "@chorus/proto";

function makeHub() {
  let onMessage: ((m: HubToClientMessage) => void) | undefined;
  let onState: ((s: "connected" | "disconnected") => void) | undefined;
  const sent: any[] = [];
  return {
    bind: (m: typeof onMessage, s: typeof onState) => {
      onMessage = m;
      onState = s;
    },
    emit: (m: HubToClientMessage) => onMessage?.(m),
    setState: (s: "connected" | "disconnected") => onState?.(s),
    send: (m: any) => sent.push(m),
    sent,
  };
}

describe("App", () => {
  it("renders disconnected initially", () => {
    const hub = makeHub();
    const ui = render(<App bindHub={hub.bind} sendToHub={hub.send} />);
    expect(ui.lastFrame()).toContain("disconnected");
  });

  it("renders connected state after onState fires", () => {
    const hub = makeHub();
    const ui = render(<App bindHub={hub.bind} sendToHub={hub.send} />);
    hub.setState("connected");
    expect(ui.lastFrame()).toContain("connected");
  });

  it("lists wrappers from queue_update", () => {
    const hub = makeHub();
    const ui = render(<App bindHub={hub.bind} sendToHub={hub.send} />);
    const update: QueueUpdate = {
      type: "queue_update",
      wrappers: [
        { name: "backend", state: "working", summary: "tests" },
        { name: "frontend", state: "waiting_for_input" },
      ],
    };
    hub.emit(update);
    const frame = ui.lastFrame()!;
    expect(frame).toContain("backend");
    expect(frame).toContain("frontend");
    expect(frame).toContain("working");
  });

  it("displays an attention_request prompt", () => {
    const hub = makeHub();
    const ui = render(<App bindHub={hub.bind} sendToHub={hub.send} />);
    const req: AttentionRequest = {
      type: "attention_request",
      wrapper: "backend",
      eventId: "ev_1",
      message: "Allow Bash(git push)?",
      priority: "blocking",
    };
    hub.emit(req);
    const frame = ui.lastFrame()!;
    expect(frame).toContain("backend");
    expect(frame).toContain("Allow Bash(git push)?");
  });
});
```

- [ ] **Step 2: Run — should fail**

Run: `npx vitest run clients/term/tests/`
Expected: FAIL — `../src/app.js` does not exist.

- [ ] **Step 3: Implement `clients/term/src/app.tsx`**

```typescript
import React, { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import type {
  HubToClientMessage,
  ClientToHubMessage,
  WrapperSnapshot,
  AttentionRequest,
} from "@chorus/proto";

type HubBind = (
  onMessage: (m: HubToClientMessage) => void,
  onState: (s: "connected" | "disconnected") => void
) => void;

interface AppProps {
  bindHub: HubBind;
  sendToHub: (m: ClientToHubMessage) => void;
}

export function App({ bindHub, sendToHub }: AppProps) {
  const [connection, setConnection] = useState<"connected" | "disconnected">(
    "disconnected"
  );
  const [wrappers, setWrappers] = useState<WrapperSnapshot[]>([]);
  const [pending, setPending] = useState<AttentionRequest | undefined>();
  const [input, setInput] = useState("");

  useEffect(() => {
    bindHub(
      (m) => {
        if (m.type === "queue_update") {
          setWrappers(m.wrappers);
        } else if (m.type === "attention_request") {
          setPending(m);
        }
      },
      (s) => setConnection(s)
    );
  }, [bindHub]);

  useInput((ch, key) => {
    if (!pending) return;
    if (key.return) {
      sendToHub({
        type: "user_response",
        wrapper: pending.wrapper,
        eventId: pending.eventId,
        text: input,
      });
      setPending(undefined);
      setInput("");
      return;
    }
    if (key.backspace || key.delete) {
      setInput((s) => s.slice(0, -1));
      return;
    }
    if (key.escape) {
      setPending(undefined);
      setInput("");
      return;
    }
    if (ch && !key.ctrl && !key.meta) {
      setInput((s) => s + ch);
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>chorus tui</Text>
      <Text>
        hub:{" "}
        <Text color={connection === "connected" ? "green" : "red"}>
          {connection}
        </Text>
      </Text>

      <Box marginTop={1} flexDirection="column">
        <Text underline>wrappers</Text>
        {wrappers.length === 0 ? (
          <Text dimColor>(none connected)</Text>
        ) : (
          wrappers.map((w) => (
            <Text key={w.name}>
              {w.name} — {w.state}
              {w.summary ? ` (${w.summary})` : ""}
            </Text>
          ))
        )}
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text underline>pending</Text>
        {pending ? (
          <Box flexDirection="column">
            <Text>
              <Text color={pending.priority === "blocking" ? "red" : "yellow"}>
                [{pending.priority}]
              </Text>{" "}
              {pending.wrapper}: {pending.message}
            </Text>
            <Text>
              reply › <Text color="cyan">{input}</Text>
              <Text>▌</Text>
            </Text>
            <Text dimColor>Enter to send · Esc to dismiss</Text>
          </Box>
        ) : (
          <Text dimColor>(no pending requests)</Text>
        )}
      </Box>
    </Box>
  );
}
```

- [ ] **Step 4: Run tests — should pass**

Run: `npx vitest run clients/term/tests/`
Expected: All 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add clients/term/src/app.tsx clients/term/tests/app.test.tsx
git commit -m "term: ink-based dashboard UI"
```

---

## Task 20: Terminal client entry point

**Files:**
- Modify: `clients/term/src/index.ts`

Wire `TermHubClient` into `<App />` and render.

- [ ] **Step 1: Replace `clients/term/src/index.ts`**

```typescript
import React from "react";
import { render } from "ink";
import { App } from "./app.js";
import { TermHubClient } from "./hubClient.js";
import type {
  HubToClientMessage,
  ClientToHubMessage,
} from "@chorus/proto";

const HUB = process.env.CHORUS_HUB_URL ?? "ws://127.0.0.1:7681/client";

let onMessage: ((m: HubToClientMessage) => void) | undefined;
let onState: ((s: "connected" | "disconnected") => void) | undefined;

const hub = new TermHubClient({
  hubUrl: HUB,
  onMessage: (m) => onMessage?.(m),
  onState: (s) => onState?.(s),
});

const bindHub = (
  message: (m: HubToClientMessage) => void,
  state: (s: "connected" | "disconnected") => void
) => {
  onMessage = message;
  onState = state;
};

const sendToHub = (m: ClientToHubMessage) => hub.send(m);

hub.start();

const { waitUntilExit } = render(
  React.createElement(App, { bindHub, sendToHub })
);

process.on("SIGINT", () => {
  hub.stop();
  process.exit(0);
});

await waitUntilExit();
hub.stop();
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 3: Manual run — hub off**

In one terminal: `npm run tui`
Expected: UI renders with `hub: disconnected` and "(none connected)" under wrappers. Press Ctrl-C to exit.

- [ ] **Step 4: Manual run — hub on**

Terminal A: `npm run hub`
Terminal B: `npm run tui`
Expected: TUI shows `hub: connected`. No wrappers yet. Ctrl-C both.

- [ ] **Step 5: Commit**

```bash
git add clients/term/src/index.ts
git commit -m "term: render App with live hub client"
```

---

## Task 21: Wrapper status reporting

**Files:**
- Modify: `wrapper/src/index.ts`

Have the wrapper periodically report its registration status to the hub on connect, so that the TUI's wrapper list updates immediately. Currently `register` happens on connect but we don't yet broadcast a `queue_update` to clients after a wrapper registers — fix that on the hub side too.

- [ ] **Step 1: Modify hub to broadcast queue_update on wrapper register**

In `hub/src/index.ts`, after the `wrappers.register(...)` call in the wrapper `register` branch, add a broadcast:

```typescript
// inside onWrapperSocket, after wrappers.register({...})
if (parsed.type === "register") {
  registeredName = parsed.name;
  wrappers.register({
    name: parsed.name,
    repoPath: parsed.repoPath,
    capabilities: parsed.capabilities,
    socket: ws,
  });
  console.log(`[hub] wrapper "${parsed.name}" registered`);
  clients.broadcast(
    JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
  );
} else if (parsed.type === "status") {
```

Also broadcast a fresh snapshot inside the `close` handler (after `wrappers.remove(...)`).

```typescript
ws.on("close", () => {
  if (registeredName) {
    wrappers.remove(registeredName);
    console.log(`[hub] wrapper "${registeredName}" disconnected`);
    clients.broadcast(
      JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
    );
  }
});
```

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: No errors.

- [ ] **Step 3: Manual three-terminal test**

Terminal A: `npm run hub`
Terminal B: `npm run tui` — should show `connected`, no wrappers.
Terminal C: `npm run wrapper -- --name=demo --repo=. --command=node -- -e "setTimeout(()=>{}, 60000)"`
(That spawns a sleeping node process in place of `claude`, just to test the registration plumbing.)
Expected in TUI: `demo — starting` appears under wrappers within a second. Kill C; the TUI's wrapper list goes back to empty.

- [ ] **Step 4: Commit**

```bash
git add hub/src/index.ts
git commit -m "hub: broadcast queue_update on wrapper register/disconnect"
```

---

## Task 22: Hub server integration test (hook → client)

**Files:**
- Modify: `hub/tests/server.test.ts`

Add an end-to-end test inside the existing file that exercises the full happy path: a wrapper WS registers, an HTTP hook POSTs, a client WS sees the resulting attention_request, the client sends a user_response, the wrapper WS receives the inject_input.

- [ ] **Step 1: Add the integration test**

Append to `hub/tests/server.test.ts`:

```typescript
import { createHubServer } from "../src/server.js";
import { WrapperRegistry, ClientRegistry } from "../src/registry.js";
import { Orchestrator } from "../src/orchestrator.js";
import { handleHook } from "../src/hookHandler.js";

describe("hub end-to-end happy path", () => {
  it("hook → client → response → wrapper", async () => {
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);

    const server = await createHubServer({
      port: 0,
      onWrapperSocket: (ws) => {
        let name: string | undefined;
        ws.on("message", (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.type === "register") {
            name = m.name;
            wrappers.register({
              name: m.name,
              repoPath: m.repoPath,
              capabilities: m.capabilities,
              socket: ws,
            });
          }
        });
        ws.on("close", () => name && wrappers.remove(name));
      },
      onClientSocket: (ws) => {
        const id = clients.add(ws);
        ws.on("message", (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.type === "user_response") {
            orch.routeUserResponse(m);
          }
        });
        ws.on("close", () => clients.remove(id));
      },
      onHookRequest: (name, payload) =>
        handleHook(name, payload, { wrappers, orch }),
    });

    // 1) wrapper connects + registers
    const wrapperWs = new WebSocket(`ws://127.0.0.1:${server.port}/wrapper`);
    await new Promise<void>((r) => wrapperWs.on("open", () => r()));
    wrapperWs.send(
      JSON.stringify({
        type: "register",
        name: "backend",
        repoPath: "/tmp/x",
        capabilities: ["text_input"],
      })
    );

    // 2) client connects
    const clientWs = new WebSocket(`ws://127.0.0.1:${server.port}/client`);
    const clientMessages: any[] = [];
    clientWs.on("message", (raw) => clientMessages.push(JSON.parse(raw.toString())));
    await new Promise<void>((r) => clientWs.on("open", () => r()));
    await new Promise((r) => setTimeout(r, 50));

    // 3) HTTP hook fires
    const res = await fetch(`http://127.0.0.1:${server.port}/hook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Wrapper-Name": "backend",
      },
      body: JSON.stringify({
        session_id: "s1",
        hook_event_name: "PermissionRequest",
        message: "Allow Bash(git push)?",
      }),
    });
    expect(res.status).toBe(200);

    // 4) client should see attention_request
    await new Promise((r) => setTimeout(r, 80));
    const attn = clientMessages.find((m) => m.type === "attention_request");
    expect(attn).toBeDefined();
    expect(attn.wrapper).toBe("backend");
    expect(attn.priority).toBe("blocking");

    // 5) client replies
    const wrapperMessages: any[] = [];
    wrapperWs.on("message", (raw) =>
      wrapperMessages.push(JSON.parse(raw.toString()))
    );
    clientWs.send(
      JSON.stringify({
        type: "user_response",
        wrapper: "backend",
        eventId: attn.eventId,
        text: "yes go ahead",
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    // 6) wrapper should receive inject_input
    const inj = wrapperMessages.find((m) => m.type === "inject_input");
    expect(inj).toBeDefined();
    expect(inj.text).toBe("yes go ahead");
    expect(inj.forEvent).toBe(attn.eventId);

    wrapperWs.close();
    clientWs.close();
    await server.close();
  });
});
```

- [ ] **Step 2: Run all hub tests**

Run: `npx vitest run hub/`
Expected: All tests pass, including the new end-to-end one.

- [ ] **Step 3: Commit**

```bash
git add hub/tests/server.test.ts
git commit -m "hub: integration test for hook → client → wrapper happy path"
```

---

## Task 23: Run full test suite + typecheck

**Files:** none

- [ ] **Step 1: Run full typecheck**

Run: `npm run typecheck`
Expected: No errors across all four packages.

- [ ] **Step 2: Run all tests**

Run: `npm test`
Expected: All test suites pass.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: Each package compiles. (We've been running via `tsx`, this just verifies the build path works for distribution.)

- [ ] **Step 4: Commit any incidental fixes**

If typecheck or build surfaced issues, fix them and commit:

```bash
git add -A
git commit -m "fix: typecheck and build issues surfaced in full check"
```

If there's nothing to commit, skip this step.

---

## Task 24: End-to-end smoke test with real `claude`

**Files:** none (manual procedure documented as a markdown checklist that should later become a `docs/smoke-test.md`)

This is the **dogfood moment**. Phase 1 isn't real until you've answered a real Claude permission prompt through the TUI.

**Prerequisites:** `claude` must be on PATH (`where claude` in PowerShell should return a path). If not, install Claude Code first.

- [ ] **Step 1: Pick a test repo**

Choose any repo on your machine. Note its absolute path (call it `$REPO`).

- [ ] **Step 2: Start the hub**

Terminal A:
```powershell
npm run hub
```
Expected: `chorus-hub listening on http://127.0.0.1:7681`.

- [ ] **Step 3: Start the TUI**

Terminal B:
```powershell
npm run tui
```
Expected: TUI renders with `hub: connected`, no wrappers.

- [ ] **Step 4: Start the wrapper**

Terminal C:
```powershell
cd $REPO
node C:\Users\thedo\git\chorus\node_modules\.bin\tsx C:\Users\thedo\git\chorus\wrapper\src\index.ts --name=test
```

(Adjust paths if you cloned chorus elsewhere. Once we add a global install in a later phase, this becomes `chorus-wrapper --name=test`.)

Expected:
- TUI now shows `test — starting` under wrappers.
- The terminal you're in looks like a normal `claude` session prompt.
- `$REPO/.claude/settings.local.json` now has Notification/Stop/PermissionRequest HTTP hook entries pointing at `http://127.0.0.1:7681/hook`.

- [ ] **Step 5: Trigger a permission prompt**

In Terminal C (inside the wrapped claude), type something like:
```
please run `git status` for me
```

When claude asks for permission to run Bash, **do not respond in Terminal C**. Instead:
- Terminal B (TUI) should show a pending blocking request: `[blocking] test: ...`
- Type `yes` and press Enter in Terminal B.

Expected in Terminal C: the Bash permission prompt resolves and `git status` runs, as if you typed `yes` directly in Terminal C.

- [ ] **Step 6: Confirm fail-toward-the-terminal**

While the wrapper is still running:
- Ctrl-C the hub (Terminal A).
- In Terminal C, ask Claude to do something normal that doesn't need permissions.
- It should still work; the wrapper just logs WS reconnection failures.
- Restart the hub. Wrapper reconnects automatically (you'll see `test` reappear in the TUI).

- [ ] **Step 7: Note any rough edges**

Create `docs/phase-1-rough-edges.md` (or open a follow-up note) listing anything that needs polish — these aren't bugs we fix now, but they inform Phase 2:
- Latency between hook fire and TUI display
- Whether the TUI redraws cleanly on terminal resize
- What happens if you type in Terminal C while a TUI prompt is pending (both will probably try to read — document the resolution we want)
- Whether the `claude.cmd` shim spawned by node-pty handles ANSI correctly on Windows ConPTY

- [ ] **Step 8: Commit the smoke-test notes (if any)**

```bash
git add docs/
git commit -m "docs: Phase 1 smoke test results and follow-up notes"
```

---

## Verification checklist (end of Phase 1)

Tick before declaring Phase 1 done:

- [ ] `npm test` is green across all four packages.
- [ ] `npm run typecheck` is clean.
- [ ] Hub + wrapper + TUI all start with no errors when launched independently.
- [ ] A real `claude` permission prompt can be answered through the TUI.
- [ ] Wrapper survives hub being killed and restarted (fail-toward-the-terminal).
- [ ] Wrapper terminal behaves identically to vanilla `claude` for non-permission interactions.
- [ ] `.claude/settings.local.json` is *not* clobbered if it already has user-defined hooks.

---

## Notes for Phase 2 hand-off

Things Phase 1 left simple that Phase 2 will need to revisit:
- **Multiple clients.** Hub currently broadcasts to all clients. Phase 2's web client + TUI might both connect; we'll need "active client" routing.
- **Reconnection back-pressure.** Wrapper backoff caps at 10s. Fine for v0.1; we'll want a real connection-state UI in Phase 2.
- **Hook payload fidelity.** We currently use `payload.message` as the prompt text. For `PermissionRequest` there's a richer payload with the actual tool name + args — surfacing those in the TUI would be a big quality-of-life win.
- **`SIGINT` propagation.** When you Ctrl-C the wrapper, we should give `claude` a chance to clean up. Right now we `kill()` the PTY directly.
- **Audit log.** PLAN.md calls for a SQLite log of every event. Phase 1 leaves it as console logging. Add the log when it'd actually help debugging — probably mid-Phase-2.
