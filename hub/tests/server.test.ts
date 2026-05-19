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
