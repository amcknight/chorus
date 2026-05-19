import WebSocket from "ws";
import {
  HubToClientMessage,
  type HubToClientMessage as HubToClientMessageT,
  type ClientToHubMessage,
} from "@chorus/proto";

export interface TermHubClientOptions {
  hubUrl: string; // ws://127.0.0.1:7681/client
  onMessage: (msg: HubToClientMessageT) => void;
  onState: (state: "connected" | "disconnected") => void;
}

export class TermHubClient {
  private ws?: WebSocket;
  private stopped = false;
  private delay = 500;
  private readonly maxDelay = 5_000;

  constructor(private opts: TermHubClientOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }

  send(message: ClientToHubMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.opts.hubUrl);
    this.ws = ws;
    ws.on("open", () => {
      this.delay = 500;
      this.opts.onState("connected");
      this.send({
        type: "register",
        modalities: ["text"],
        transport: "websocket",
      });
    });
    ws.on("message", (data) => {
      try {
        const parsed = HubToClientMessage.parse(JSON.parse(data.toString()));
        this.opts.onMessage(parsed);
      } catch (err) {
        // Surface protocol mismatches; silent drops are too easy to miss.
        console.warn("[tui] bad message from hub", err);
      }
    });
    ws.on("close", () => {
      this.opts.onState("disconnected");
      if (this.stopped) return;
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, this.maxDelay);
    });
    ws.on("error", () => {
      // close will fire next
    });
  }
}
