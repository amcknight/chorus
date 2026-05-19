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

  it("parses an inject_keys command from hub", () => {
    const raw = { type: "inject_keys", forEvent: "ev_1", text: "y" };
    const parsed = HubToWrapperMessage.parse(raw);
    expect(parsed.type).toBe("inject_keys");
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
