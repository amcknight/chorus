import {
  WrapperToHubMessage,
  ClientToHubMessage,
} from "@chorus/proto";
import { createHubServer } from "./server.js";
import { WrapperRegistry, ClientRegistry } from "./registry.js";
import { Orchestrator } from "./orchestrator.js";
import { handleHook } from "./hookHandler.js";

const PORT = Number(process.env.CHORUS_HUB_PORT ?? 7681);

const wrappers = new WrapperRegistry();
const clients = new ClientRegistry();
const orch = new Orchestrator(wrappers, clients);

const server = await createHubServer({
  port: PORT,

  onWrapperSocket: (ws) => {
    let registeredName: string | undefined;
    ws.on("message", (data) => {
      const text = data.toString();
      let parsed;
      try {
        parsed = WrapperToHubMessage.parse(JSON.parse(text));
      } catch (err) {
        console.warn("[hub] bad wrapper message", text, err);
        return;
      }
      if (parsed.type === "register") {
        registeredName = parsed.name;
        wrappers.register({
          name: parsed.name,
          repoPath: parsed.repoPath,
          capabilities: parsed.capabilities,
          socket: ws,
        });
        console.log(`[hub] wrapper "${parsed.name}" registered`);
        clients.broadcast(
          JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
        );
      } else if (parsed.type === "status") {
        if (registeredName) {
          wrappers.updateState(registeredName, parsed.state, parsed.summary);
          clients.broadcast(
            JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
          );
        }
      }
    });
    ws.on("close", () => {
      if (registeredName) {
        wrappers.remove(registeredName);
        console.log(`[hub] wrapper "${registeredName}" disconnected`);
        clients.broadcast(
          JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
        );
      }
    });
  },

  onClientSocket: (ws) => {
    const id = clients.add(ws);
    console.log(`[hub] client ${id} connected`);
    // Send initial snapshot so the TUI has something to render
    ws.send(
      JSON.stringify({ type: "queue_update", wrappers: wrappers.snapshot() })
    );

    ws.on("message", (data) => {
      const text = data.toString();
      let parsed;
      try {
        parsed = ClientToHubMessage.parse(JSON.parse(text));
      } catch (err) {
        console.warn("[hub] bad client message", text, err);
        return;
      }
      if (parsed.type === "user_response") {
        orch.routeUserResponse({
          wrapper: parsed.wrapper,
          eventId: parsed.eventId,
          text: parsed.text,
        });
      }
      // accept_attention and register currently no-op in Phase 1
    });
    ws.on("close", () => {
      clients.remove(id);
      console.log(`[hub] client ${id} disconnected`);
    });
  },

  onHookRequest: (name, payload) => {
    handleHook(name, payload, { wrappers, orch });
    // Broadcast a fresh queue snapshot so TUI states stay live
    const snap = JSON.stringify({
      type: "queue_update",
      wrappers: wrappers.snapshot(),
    });
    clients.broadcast(snap);
  },
});

console.log(`chorus-hub listening on http://127.0.0.1:${server.port}`);

process.on("SIGINT", async () => {
  console.log("\n[hub] shutting down");
  await server.close();
  process.exit(0);
});
