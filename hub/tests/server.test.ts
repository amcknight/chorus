import { describe, it, expect, afterEach } from "vitest";
import WebSocket from "ws";
import { createHubServer, type HubServer } from "../src/server.js";
import { WrapperRegistry, ClientRegistry } from "../src/registry.js";
import { Orchestrator } from "../src/orchestrator.js";
import { handleHook } from "../src/hookHandler.js";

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
