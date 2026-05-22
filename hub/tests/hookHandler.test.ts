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

  it("Stop returns wrapper to idle without enqueueing", () => {
    const { wrappers, orch } = setup();
    const spy = vi.spyOn(orch, "enqueueAttentionRequest");
    handleHook("backend", {
      session_id: "s1",
      hook_event_name: "Stop",
    }, { wrappers, orch });
    expect(spy).not.toHaveBeenCalled();
    expect(wrappers.get("backend")?.state).toBe("idle");
  });

  it("SessionStart marks wrapper idle", () => {
    const { wrappers, orch } = setup();
    handleHook("backend", {
      session_id: "s1",
      hook_event_name: "SessionStart",
    }, { wrappers, orch });
    expect(wrappers.get("backend")?.state).toBe("idle");
  });

  it("UserPromptSubmit marks wrapper working", () => {
    const { wrappers, orch } = setup();
    handleHook("backend", {
      session_id: "s1",
      hook_event_name: "UserPromptSubmit",
    }, { wrappers, orch });
    expect(wrappers.get("backend")?.state).toBe("working");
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
