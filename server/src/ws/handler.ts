import type http from "node:http";
import type { Duplex } from "node:stream";
import { URL } from "node:url";
import { WebSocketServer } from "ws";
import type { PostgresDb } from "../db/postgres.js";
import { verifyAccessToken } from "../auth/jwt.js";
import type { RoomManager } from "./room.js";

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

function tokenFromRequest(request: http.IncomingMessage, url: URL): string | null {
  const queryToken = url.searchParams.get("token");
  if (queryToken) {
    return queryToken;
  }

  const auth = request.headers.authorization;
  if (auth?.startsWith("Bearer ")) {
    return auth.slice("Bearer ".length);
  }

  return null;
}

export function attachWebSocketServer(
  server: http.Server,
  db: PostgresDb,
  roomManager: RoomManager
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (request, socket, head) => {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
    const match = url.pathname.match(/^\/ws\/documents\/([a-f0-9-]+)$/i);
    if (!match) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }

    const token = tokenFromRequest(request, url);
    if (!token) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }

    try {
      const payload = verifyAccessToken(token);
      const user = await db.findUserById(payload.sub);
      if (!user) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      const documentId = match[1];
      const access = await db.getDocumentForUser(documentId, user.id);
      if (!access) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
        void roomManager.join(documentId, ws, user, access.role).catch((error) => {
          console.error("Failed to join room", error);
          ws.close(1011, "Failed to join room");
        });
      });
    } catch (error) {
      rejectUpgrade(socket, 401, "Unauthorized");
    }
  });

  return wss;
}
