import type http from "node:http";
import * as Y from "yjs";
import { PostgresDb } from "../db/postgres.js";
import { createRefreshToken, signAccessToken, verifyAccessToken } from "../auth/jwt.js";
import type { AuthUser, DocumentRole } from "../types.js";
import { canAdmin, canWrite } from "../types.js";
import type { RoomManager } from "../ws/room.js";

const allowedRoles = new Set<DocumentRole>(["editor", "viewer"]);

type JsonValue = Record<string, unknown> | unknown[];

function applyCors(req: http.IncomingMessage, res: http.ServerResponse): void {
  const origin = req.headers.origin ?? process.env.CLIENT_ORIGIN ?? "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function sendJson(res: http.ServerResponse, status: number, body: JsonValue): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function sendError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

async function readJson<T extends Record<string, unknown>>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) {
    return {} as T;
  }

  return JSON.parse(raw) as T;
}

function bearerToken(req: http.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return null;
  }
  return header.slice("Bearer ".length);
}

async function requireUser(req: http.IncomingMessage, db: PostgresDb): Promise<AuthUser | null> {
  const token = bearerToken(req);
  if (!token) {
    return null;
  }

  const payload = verifyAccessToken(token);
  return db.findUserById(payload.sub);
}

async function tokenResponse(db: PostgresDb, user: AuthUser): Promise<Record<string, unknown>> {
  const refreshToken = createRefreshToken();
  const refreshExpiresAt = await db.storeRefreshToken(user.id, refreshToken);
  return {
    user,
    accessToken: signAccessToken(user),
    refreshToken,
    refreshExpiresAt: refreshExpiresAt.toISOString()
  };
}

function initialYjsState(title: string, user: AuthUser): Uint8Array {
  const doc = new Y.Doc();
  doc.getMap("metadata").set("title", title);
  doc.getMap("metadata").set("createdBy", user.id);
  doc.getText("plainText");
  doc.getXmlFragment("content");
  return Y.encodeStateAsUpdate(doc);
}

export async function handleApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  db: PostgresDb,
  roomManager: RoomManager
): Promise<void> {
  applyCors(req, res);

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    if (url.pathname === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (parts[0] !== "api") {
      sendError(res, 404, "Not found");
      return;
    }

    if (parts[1] === "auth" && parts[2] === "register" && req.method === "POST") {
      const body = await readJson<{ email?: string; name?: string; password?: string }>(req);
      if (!body.email || !body.name || !body.password || body.password.length < 8) {
        sendError(res, 400, "Email, name, and an 8+ character password are required");
        return;
      }
      const user = await db.createUser(body.email, body.name, body.password);
      sendJson(res, 201, await tokenResponse(db, user));
      return;
    }

    if (parts[1] === "auth" && parts[2] === "login" && req.method === "POST") {
      const body = await readJson<{ email?: string; password?: string }>(req);
      if (!body.email || !body.password) {
        sendError(res, 400, "Email and password are required");
        return;
      }
      const user = await db.verifyPassword(body.email, body.password);
      if (!user) {
        sendError(res, 401, "Invalid email or password");
        return;
      }
      sendJson(res, 200, await tokenResponse(db, user));
      return;
    }

    if (parts[1] === "auth" && parts[2] === "refresh" && req.method === "POST") {
      const body = await readJson<{ refreshToken?: string }>(req);
      if (!body.refreshToken) {
        sendError(res, 400, "Refresh token is required");
        return;
      }
      const result = await db.consumeRefreshToken(body.refreshToken);
      if (!result) {
        sendError(res, 401, "Invalid refresh token");
        return;
      }
      if (result.compromised) {
        // A previously-rotated token was replayed — all sessions for this user
        // have been revoked. Return 401 so both the attacker and the legitimate
        // client are forced to log in again with their password.
        console.warn(`Refresh token reuse detected for user ${result.userId} — all sessions revoked`);
        sendError(res, 401, "Session invalidated: please log in again");
        return;
      }
      sendJson(res, 200, await tokenResponse(db, result.user));
      return;
    }

    const user = await requireUser(req, db);
    if (!user) {
      sendError(res, 401, "Unauthorized");
      return;
    }

    if (parts[1] === "me" && req.method === "GET") {
      sendJson(res, 200, { user });
      return;
    }

    if (parts[1] === "documents" && parts.length === 2 && req.method === "GET") {
      sendJson(res, 200, { documents: await db.listDocuments(user.id) });
      return;
    }

    if (parts[1] === "documents" && parts.length === 2 && req.method === "POST") {
      const body = await readJson<{ title?: string }>(req);
      const title = body.title?.trim() || "Untitled document";
      const document = await db.createDocument(user.id, title, initialYjsState(title, user));
      sendJson(res, 201, { document });
      return;
    }

    if (parts[1] === "documents" && parts[2]) {
      const documentId = parts[2];
      const access = await db.getDocumentForUser(documentId, user.id);
      if (!access) {
        sendError(res, 404, "Document not found");
        return;
      }

      if (parts.length === 3 && req.method === "GET") {
        sendJson(res, 200, { document: access });
        return;
      }

      if (parts.length === 3 && req.method === "PATCH") {
        if (!canWrite(access.role)) {
          sendError(res, 403, "Editor access required");
          return;
        }
        const body = await readJson<{ title?: string }>(req);
        const title = body.title?.trim();
        if (!title) {
          sendError(res, 400, "Title is required");
          return;
        }
        await db.renameDocument(documentId, user.id, title);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (parts.length === 3 && req.method === "DELETE") {
        if (!canAdmin(access.role)) {
          sendError(res, 403, "Owner access required");
          return;
        }
        const deleted = await db.deleteDocument(documentId, user.id);
        sendJson(res, deleted ? 200 : 404, { ok: deleted });
        return;
      }

      if (parts[3] === "share" && req.method === "POST") {
        if (!canAdmin(access.role)) {
          sendError(res, 403, "Owner access required");
          return;
        }
        const body = await readJson<{ email?: string; role?: DocumentRole }>(req);
        const role = body.role === "editor" || body.role === "viewer" ? body.role : null;
        if (!body.email || !role || !allowedRoles.has(role)) {
          sendError(res, 400, "Email and editor/viewer role are required");
          return;
        }
        const collaborator = await db.shareDocument(documentId, user.id, body.email, role);
        if (!collaborator) {
          sendError(res, 404, "Collaborator must already have an account");
          return;
        }
        sendJson(res, 200, { collaborator, role });
        return;
      }

      if (parts[3] === "versions" && req.method === "GET") {
        sendJson(res, 200, { versions: await db.listVersions(documentId, user.id) });
        return;
      }

      if (parts[3] === "versions" && req.method === "POST") {
        if (!canWrite(access.role)) {
          sendError(res, 403, "Editor access required");
          return;
        }
        const body = await readJson<{ name?: string }>(req);
        const name = body.name?.trim() || `Version ${new Date().toLocaleString()}`;
        const state = await roomManager.encodeDocumentState(documentId);
        const version = await db.saveVersion(documentId, user.id, name, state);
        sendJson(res, 201, { version });
        return;
      }
    }

    sendError(res, 404, "Not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Internal server error";
    if (message.includes("duplicate key")) {
      sendError(res, 409, "Resource already exists");
      return;
    }
    console.error("API error", error);
    sendError(res, 500, "Internal server error");
  }
}
