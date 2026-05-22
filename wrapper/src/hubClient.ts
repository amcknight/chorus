import WebSocket from "ws";
import {
  HubToWrapperMessage,
  type Capability,
  type HubToWrapperMessage as HubToWrapperMessageT,
} from "@chorus/proto";

export interface HubClientOptions {
  hubUrl: string;          // e.g. ws://127.0.0.1:7681/wrapper
  wrapperName: string;
  repoPath: string;
  capabilities: Capability[];
  onMessage?: (msg: HubToWrapperMessageT) => void;
  onStateChange?: (state: "connected" | "disconnected") => void;
}

export class HubClient {
  private ws?: WebSocket;
  private stopped = false;
  private reconnectDelayMs = 500;
  private readonly maxBackoffMs = 10_000;

  constructor(private opts: HubClientOptions) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }

  private connect(): void {
    if (this.stopped) return;

    const ws = new WebSocket(this.opts.hubUrl);
    this.ws = ws;

    ws.on("open", () => {
      this.reconnectDelayMs = 500;
      this.opts.onStateChange?.("connected");
      ws.send(
        JSON.stringify({
          type: "register",
          name: this.opts.wrapperName,
          repoPath: this.opts.repoPath,
          capabilities: this.opts.capabilities,
        })
      );
      // Claude's SessionStart hook can fire before this WebSocket finishes
      // registering, leaving the wrapper stuck in "starting". Self-report
      // idle immediately after register so the TUI reflects the steady state
      // even if SessionStart raced past us.
      ws.send(JSON.stringify({ type: "status", state: "idle" }));
    });

    ws.on("message", (data) => {
      try {
        const parsed = HubToWrapperMessage.parse(JSON.parse(data.toString()));
        this.opts.onMessage?.(parsed);
      } catch (err) {
        console.warn("[wrapper] bad message from hub", err);
      }
    });

    ws.on("close", () => {
      this.opts.onStateChange?.("disconnected");
      this.scheduleReconnect();
    });

    ws.on("error", () => {
      // 'error' is always followed by 'close'; let close drive reconnect.
    });
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(
      this.reconnectDelayMs * 2,
      this.maxBackoffMs
    );
    setTimeout(() => this.connect(), delay);
  }
}
