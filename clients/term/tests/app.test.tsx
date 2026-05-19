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
