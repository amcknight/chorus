import http from "node:http";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";

export interface HubServerOptions {
  port: number;
  onWrapperSocket?: (ws: WebSocket) => void;
  onClientSocket?: (ws: WebSocket) => void;
  onHookRequest?: (
    wrapperName: string,
    payload: unknown
  ) => Promise<void> | void;
}

export interface HubServer {
  port: number;
  close: () => Promise<void>;
}

export async function createHubServer(
  opts: HubServerOptions
): Promise<HubServer> {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.post("/hook", async (req, res) => {
    const wrapperName = req.header("X-Wrapper-Name");
    if (!wrapperName) {
      res.status(400).json({ error: "missing X-Wrapper-Name header" });
      return;
    }
    try {
      await opts.onHookRequest?.(wrapperName, req.body);
    } catch (err) {
      console.error("hook handler error", err);
    }
    // Always 200; we never want to block claude on our processing.
    res.status(200).json({ continue: true });
  });

  const httpServer = http.createServer(app);
  const wrapperWss = new WebSocketServer({ noServer: true });
  const clientWss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = req.url ?? "";
    if (url.startsWith("/wrapper")) {
      wrapperWss.handleUpgrade(req, socket, head, (ws) => {
        wrapperWss.emit("connection", ws, req);
        opts.onWrapperSocket?.(ws);
      });
    } else if (url.startsWith("/client")) {
      clientWss.handleUpgrade(req, socket, head, (ws) => {
        clientWss.emit("connection", ws, req);
        opts.onClientSocket?.(ws);
      });
    } else {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => httpServer.listen(opts.port, resolve));
  const addr = httpServer.address();
  const port = typeof addr === "object" && addr ? addr.port : opts.port;

  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        wrapperWss.close();
        clientWss.close();
        httpServer.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
