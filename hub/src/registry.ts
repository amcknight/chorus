import type { WebSocket } from "ws";
import type {
  Capability,
  WrapperState,
  WrapperSnapshot,
} from "@chorus/proto";

export interface WrapperRecord {
  name: string;
  repoPath: string;
  capabilities: Capability[];
  state: WrapperState;
  summary?: string;
  socket: WebSocket;
}

export class WrapperRegistry {
  private wrappers = new Map<string, WrapperRecord>();

  register(input: {
    name: string;
    repoPath: string;
    capabilities: Capability[];
    socket: WebSocket;
  }): void {
    const existing = this.wrappers.get(input.name);
    if (existing) {
      console.warn(
        `[hub] wrapper "${input.name}" re-registered; closing previous socket. ` +
          `If two wrappers share a name they will hijack each other — use distinct --name values.`
      );
      existing.socket.close();
    }
    this.wrappers.set(input.name, {
      ...input,
      state: "starting",
    });
  }

  updateState(name: string, state: WrapperState, summary?: string): void {
    const w = this.wrappers.get(name);
    if (!w) return;
    w.state = state;
    w.summary = summary;
  }

  remove(name: string): void {
    this.wrappers.delete(name);
  }

  get(name: string): WrapperRecord | undefined {
    return this.wrappers.get(name);
  }

  snapshot(): WrapperSnapshot[] {
    return [...this.wrappers.values()].map((w) => ({
      name: w.name,
      state: w.state,
      summary: w.summary,
    }));
  }
}

export interface ClientRecord {
  id: string;
  socket: WebSocket;
}

export class ClientRegistry {
  private clients = new Map<string, ClientRecord>();
  private nextId = 1;

  add(socket: WebSocket): string {
    const id = `c_${this.nextId++}`;
    this.clients.set(id, { id, socket });
    return id;
  }

  remove(id: string): void {
    this.clients.delete(id);
  }

  list(): ClientRecord[] {
    return [...this.clients.values()];
  }

  broadcast(message: string): void {
    for (const c of this.clients.values()) {
      try {
        c.socket.send(message);
      } catch {
        // ignore — the next IO will discover the dead socket
      }
    }
  }
}
