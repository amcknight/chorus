import type {
  Priority,
  AttentionRequest,
  InjectInputMessage,
} from "@chorus/proto";
import { WrapperRegistry, ClientRegistry } from "./registry.js";

interface QueuedEvent {
  eventId: string;
  wrapper: string;
  message: string;
  priority: Priority;
  enqueuedAt: number;
}

const PRIORITY_RANK: Record<Priority, number> = {
  blocking: 0,
  normal: 1,
  muted: 2,
};

export class Orchestrator {
  private queue: QueuedEvent[] = [];
  private nextId = 1;

  constructor(
    private wrappers: WrapperRegistry,
    private clients: ClientRegistry
  ) {}

  enqueueAttentionRequest(input: {
    wrapper: string;
    message: string;
    priority: Priority;
  }): string {
    const eventId = `ev_${this.nextId++}`;
    this.queue.push({
      eventId,
      wrapper: input.wrapper,
      message: input.message,
      priority: input.priority,
      enqueuedAt: Date.now(),
    });
    this.sortQueue();

    const req: AttentionRequest = {
      type: "attention_request",
      wrapper: input.wrapper,
      eventId,
      message: input.message,
      priority: input.priority,
    };
    this.clients.broadcast(JSON.stringify(req));
    return eventId;
  }

  peek(): QueuedEvent | undefined {
    return this.queue[0];
  }

  routeUserResponse(input: {
    wrapper: string;
    eventId: string;
    text: string;
  }): void {
    const idx = this.queue.findIndex(
      (q) => q.eventId === input.eventId && q.wrapper === input.wrapper
    );
    if (idx < 0) return; // unknown — silently drop
    this.queue.splice(idx, 1);

    const wrapper = this.wrappers.get(input.wrapper);
    if (!wrapper) return;
    const msg: InjectInputMessage = {
      type: "inject_input",
      forEvent: input.eventId,
      text: input.text,
    };
    try {
      wrapper.socket.send(JSON.stringify(msg));
    } catch {
      // socket gone — wrapper will reconnect or user retries
    }
  }

  private sortQueue(): void {
    this.queue.sort((a, b) => {
      const r = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      if (r !== 0) return r;
      return a.enqueuedAt - b.enqueuedAt;
    });
  }
}
