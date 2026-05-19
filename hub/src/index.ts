import { createHubServer } from "./server.js";

const PORT = Number(process.env.CHORUS_HUB_PORT ?? 7681);

const server = await createHubServer({
  port: PORT,
  onWrapperSocket: (ws) => {
    console.log("[hub] wrapper connected");
    ws.on("close", () => console.log("[hub] wrapper disconnected"));
  },
  onClientSocket: (ws) => {
    console.log("[hub] client connected");
    ws.on("close", () => console.log("[hub] client disconnected"));
  },
  onHookRequest: (name, payload) => {
    console.log("[hub] hook from", name, payload);
  },
});

console.log(`chorus-hub listening on http://127.0.0.1:${server.port}`);
