import React from "react";
import { render } from "ink";
import { App } from "./app.js";
import { TermHubClient } from "./hubClient.js";
import type {
  HubToClientMessage,
  ClientToHubMessage,
} from "@chorus/proto";

const HUB = process.env.CHORUS_HUB_URL ?? "ws://127.0.0.1:7681/client";

let onMessage: ((m: HubToClientMessage) => void) | undefined;
let onState: ((s: "connected" | "disconnected") => void) | undefined;

const hub = new TermHubClient({
  hubUrl: HUB,
  onMessage: (m) => onMessage?.(m),
  onState: (s) => onState?.(s),
});

const bindHub = (
  message: (m: HubToClientMessage) => void,
  state: (s: "connected" | "disconnected") => void
) => {
  onMessage = message;
  onState = state;
};

const sendToHub = (m: ClientToHubMessage) => hub.send(m);

hub.start();

const { waitUntilExit } = render(
  React.createElement(App, { bindHub, sendToHub })
);

process.on("SIGINT", () => {
  hub.stop();
  process.exit(0);
});

await waitUntilExit();
hub.stop();
