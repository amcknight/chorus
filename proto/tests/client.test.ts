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
