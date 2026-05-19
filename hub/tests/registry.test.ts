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
