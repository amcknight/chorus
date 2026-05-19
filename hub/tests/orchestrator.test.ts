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
