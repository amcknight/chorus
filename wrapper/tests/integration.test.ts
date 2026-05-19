import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createHubServer, type HubServer } from "../../hub/src/server.js";
import { WrapperRegistry, ClientRegistry } from "../../hub/src/registry.js";
import { Orchestrator } from "../../hub/src/orchestrator.js";
import { handleHook } from "../../hub/src/hookHandler.js";
import { HubClient } from "../src/hubClient.js";
import { PtyHost } from "../src/ptyHost.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(__dirname, "fakeClaude.mjs");
const NODE_BIN = process.platform === "win32" ? "node.exe" : "node";

async function waitFor(
  check: () => boolean,
  timeoutMs = 5000,
  label = "condition"
): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor(${label}) timed out after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

function makeLogFile(): string {
  return path.join(os.tmpdir(), `chorus-fake-${Date.now()}-${Math.random().toString(36).slice(2)}.log`);
}

describe("wrapper end-to-end with fake claude", () => {
  let server: HubServer | undefined;
  let ptyHost: PtyHost | undefined;
  let hubClient: HubClient | undefined;
  let clientWs: WebSocket | undefined;
  let logFile: string | undefined;

  afterEach(async () => {
    hubClient?.stop();
    ptyHost?.stop();
    if (clientWs && clientWs.readyState === WebSocket.OPEN) clientWs.close();
    if (server) await server.close();
    if (logFile && fs.existsSync(logFile)) {
      try { fs.unlinkSync(logFile); } catch { /* fakeClaude may still hold it */ }
    }
    server = undefined;
    ptyHost = undefined;
    hubClient = undefined;
    clientWs = undefined;
    logFile = undefined;
  });

  it("hook → client → user_response → PTY injects into fake-claude stdin", async () => {
    // ── hub side
    const wrappers = new WrapperRegistry();
    const clients = new ClientRegistry();
    const orch = new Orchestrator(wrappers, clients);
    server = await createHubServer({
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
          if (m.type === "user_response") orch.routeUserResponse(m);
        });
        ws.on("close", () => clients.remove(id));
      },
      onHookRequest: (name, payload) =>
        handleHook(name, payload, { wrappers, orch }),
    });

    // ── wrapper side: spawn fake-claude, route hub messages to PTY
    logFile = makeLogFile();
    let ptyBuffer = "";
    ptyHost = new PtyHost({
      command: NODE_BIN,
      args: [FAKE_CLAUDE],
      cwd: os.tmpdir(),
      env: { CHORUS_FAKE_CLAUDE_LOG: logFile },
      passthrough: false,
      onData: (chunk) => {
        ptyBuffer += chunk;
      },
    });
    ptyHost.start();
    await waitFor(() => ptyBuffer.includes("FAKE_READY"), 5000, "FAKE_READY");

    hubClient = new HubClient({
      hubUrl: `ws://127.0.0.1:${server.port}/wrapper`,
      wrapperName: "test",
      repoPath: os.tmpdir(),
      capabilities: ["text_input", "interrupt"],
      onMessage: (msg) => {
        if (msg.type === "inject_input") ptyHost!.writeInjectedInput(msg.text);
        else if (msg.type === "inject_keys") ptyHost!.writeKeys(msg.text);
        else if (msg.type === "interrupt") ptyHost!.interrupt();
      },
    });
    hubClient.start();
    await waitFor(() => wrappers.get("test") !== undefined, 3000, "register");

    // ── client side
    clientWs = new WebSocket(`ws://127.0.0.1:${server.port}/client`);
    const clientMessages: any[] = [];
    clientWs.on("message", (raw) =>
      clientMessages.push(JSON.parse(raw.toString()))
    );
    await new Promise<void>((r) => clientWs!.on("open", () => r()));

    // ── fire hook
    const res = await fetch(`http://127.0.0.1:${server.port}/hook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Wrapper-Name": "test",
      },
      body: JSON.stringify({
        session_id: "s1",
        hook_event_name: "PermissionRequest",
        message: "Allow Bash(git push)?",
      }),
    });
    expect(res.status).toBe(200);

    await waitFor(
      () => clientMessages.some((m) => m.type === "attention_request"),
      3000,
      "attention_request"
    );
    const attn = clientMessages.find((m) => m.type === "attention_request");
    expect(attn.wrapper).toBe("test");
    expect(attn.priority).toBe("blocking");

    // ── reply
    clientWs.send(
      JSON.stringify({
        type: "user_response",
        wrapper: "test",
        eventId: attn.eventId,
        text: "yes go ahead",
      })
    );

    // ── assert fake-claude's stdin received the bytes
    await waitFor(
      () => fs.readFileSync(logFile!, "utf8").includes("yes go ahead"),
      5000,
      "fake-claude received injection"
    );
    const log = fs.readFileSync(logFile, "utf8");
    expect(log).toContain("yes go ahead");
  }, 20_000);

  it("inject_keys delivers raw bytes without an implicit newline", async () => {
    logFile = makeLogFile();
    let ptyBuffer = "";
    ptyHost = new PtyHost({
      command: NODE_BIN,
      args: [FAKE_CLAUDE],
      cwd: os.tmpdir(),
      env: { CHORUS_FAKE_CLAUDE_LOG: logFile },
      passthrough: false,
      onData: (chunk) => {
        ptyBuffer += chunk;
      },
    });
    ptyHost.start();
    await waitFor(() => ptyBuffer.includes("FAKE_READY"), 5000, "FAKE_READY");

    ptyHost.writeKeys("y");

    await waitFor(
      () => fs.readFileSync(logFile!, "utf8").length > 0,
      5000,
      "fake-claude received key"
    );
    const log = fs.readFileSync(logFile, "utf8");
    // fake-claude is in raw mode and writes every received byte verbatim.
    // writeKeys should deliver exactly "y" — no \r, no \n appended by us.
    expect(log).toBe("y");
  }, 10_000);
});
