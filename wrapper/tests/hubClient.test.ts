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

  it("sends register then status:idle on connect", async () => {
    const { port, received } = await startServer();
    client = new HubClient({
      hubUrl: `ws://127.0.0.1:${port}/wrapper`,
      wrapperName: "backend",
      repoPath: "/tmp/x",
      capabilities: ["text_input", "interrupt"],
    });
    client.start();
    await new Promise((r) => setTimeout(r, 100));
    expect(received).toHaveLength(2);
    expect(JSON.parse(received[0]!)).toMatchObject({
      type: "register",
      name: "backend",
      repoPath: "/tmp/x",
    });
    // SessionStart hook racing against ws registration means we can't rely on
    // hooks to transition out of "starting" — wrapper self-reports idle.
    expect(JSON.parse(received[1]!)).toMatchObject({
      type: "status",
      state: "idle",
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
