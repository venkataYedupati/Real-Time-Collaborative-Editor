import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { RawData } from "ws";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { AuthUser, DocumentRole } from "../types.js";
import { canWrite } from "../types.js";
import type { PostgresDb, PendingUpdateRecord, SnapshotRecord } from "../db/postgres.js";
import type { RedisRelay, RedisRelayPayload } from "../redis/pubsub.js";
import {
  applyRemoteAwareness,
  encodeChangedAwareness,
  removeConnectionAwareness,
  type AwarenessOrigin
} from "./awareness.js";
import {
  decodeMessage,
  MessageType,
  sendBinary,
  sendJson
} from "./protocol.js";

type ClientConnection = {
  id: string;
  ws: WebSocket;
  user: AuthUser;
  role: DocumentRole;
};

function allChangedClients(change: { added: number[]; updated: number[]; removed: number[] }): number[] {
  return [...change.added, ...change.updated, ...change.removed];
}

export class Room {
  readonly ydoc = new Y.Doc();
  readonly awareness = new Awareness(this.ydoc);

  private readonly clients = new Map<string, ClientConnection>();
  private readonly connectionAwarenessClients = new Map<string, Set<number>>();
  private saveTimer: NodeJS.Timeout | null = null;
  private updateSeq = 0;
  private redisStreamId = "0-0";
  private snapshotInFlight = false;

  constructor(
    readonly documentId: string,
    private readonly db: PostgresDb,
    private readonly redis: RedisRelay,
    private readonly serverId: string,
    private readonly snapshotIntervalMs: number
  ) {
    this.ydoc.getMap("metadata");
    this.ydoc.getText("plainText");
    this.ydoc.getXmlFragment("content");

    this.awareness.setLocalState(null);
    this.awareness.on("update", (
      change: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown
    ) => {
      this.handleAwarenessChange(change, origin as AwarenessOrigin | undefined);
    });
  }

  load(snapshot: SnapshotRecord | null, pendingUpdates: PendingUpdateRecord[]): void {
    if (snapshot) {
      Y.applyUpdate(this.ydoc, snapshot.state, "snapshot");
      this.updateSeq = snapshot.updateSeq;
      this.redisStreamId = snapshot.redisStreamId;
    }

    for (const pending of pendingUpdates) {
      Y.applyUpdate(this.ydoc, pending.update, "pending");
      this.updateSeq = Math.max(this.updateSeq, pending.id);
      if (pending.redisStreamId) {
        this.redisStreamId = pending.redisStreamId;
      }
    }

    this.startSnapshotTimer();
  }

  join(ws: WebSocket, user: AuthUser, role: DocumentRole): void {
    const connection: ClientConnection = {
      id: randomUUID(),
      ws,
      user,
      role
    };
    this.clients.set(connection.id, connection);

    sendBinary(ws, MessageType.SyncState, Y.encodeStateAsUpdate(this.ydoc));
    sendJson(ws, MessageType.Saved, {
      savedAt: new Date().toISOString(),
      role
    });

    const existingAwareness = Array.from(this.awareness.getStates().keys());
    if (existingAwareness.length > 0) {
      sendBinary(ws, MessageType.Awareness, encodeChangedAwareness(this.awareness, existingAwareness));
    }

    ws.on("message", (data) => {
      void this.handleMessage(connection, data);
    });

    ws.on("close", () => {
      this.removeConnection(connection.id);
    });

    ws.on("error", () => {
      this.removeConnection(connection.id);
    });
  }

  clientCount(): number {
    return this.clients.size;
  }

  encodeState(): Uint8Array {
    return Y.encodeStateAsUpdate(this.ydoc);
  }

  async persistSnapshot(): Promise<void> {
    if (this.snapshotInFlight) {
      return;
    }

    this.snapshotInFlight = true;
    try {
      const state = Y.encodeStateAsUpdate(this.ydoc);
      await this.db.saveSnapshot(this.documentId, state, this.updateSeq, this.redisStreamId);
      this.broadcastJson(MessageType.Saved, {
        savedAt: new Date().toISOString()
      });
    } finally {
      this.snapshotInFlight = false;
    }
  }

  async destroy(): Promise<void> {
    if (this.saveTimer) {
      clearInterval(this.saveTimer);
      this.saveTimer = null;
    }
    await this.persistSnapshot();
    this.ydoc.destroy();
  }

  async applyRedisMessage(message: RedisRelayPayload): Promise<void> {
    const payload = this.redis.decodePayload(message.payload);
    if (message.type === "update") {
      Y.applyUpdate(this.ydoc, payload, "redis");
      if (message.streamId) {
        this.redisStreamId = message.streamId;
      }
      this.broadcast(MessageType.Update, payload);
      return;
    }

    applyRemoteAwareness(this.awareness, payload, { source: "redis" });
  }

  private startSnapshotTimer(): void {
    if (this.saveTimer) {
      return;
    }

    this.saveTimer = setInterval(() => {
      void this.persistSnapshot().catch((error) => {
        console.error(`Snapshot failed for document ${this.documentId}`, error);
      });
    }, this.snapshotIntervalMs);
    this.saveTimer.unref();
  }

  private async handleMessage(connection: ClientConnection, data: RawData): Promise<void> {
    let message;
    try {
      message = decodeMessage(data);
    } catch (error) {
      sendJson(connection.ws, MessageType.Error, { message: "Invalid binary message" });
      return;
    }

    if (message.type === MessageType.Update) {
      if (!canWrite(connection.role)) {
        sendJson(connection.ws, MessageType.Error, { message: "Document is read-only for this user" });
        return;
      }
      await this.applyClientUpdate(connection, message.payload);
      return;
    }

    if (message.type === MessageType.Awareness) {
      applyRemoteAwareness(this.awareness, message.payload, {
        source: "local",
        connectionId: connection.id
      });
    }
  }

  private async applyClientUpdate(connection: ClientConnection, update: Uint8Array): Promise<void> {
    Y.applyUpdate(this.ydoc, update, connection.id);
    this.broadcast(MessageType.Update, update, connection.id);

    let streamId: string | null = null;
    try {
      streamId = await this.redis.publishUpdate(this.documentId, update);
      if (streamId) {
        this.redisStreamId = streamId;
      }
    } catch (error) {
      console.warn("Redis update relay failed:", error);
    }

    const seq = await this.db.appendUpdate(this.documentId, update, this.serverId, streamId);
    this.updateSeq = Math.max(this.updateSeq, seq);
  }

  private handleAwarenessChange(
    change: { added: number[]; updated: number[]; removed: number[] },
    origin?: AwarenessOrigin
  ): void {
    const changedClients = allChangedClients(change);
    if (changedClients.length === 0) {
      return;
    }

    if (origin?.source === "local") {
      const tracked = this.connectionAwarenessClients.get(origin.connectionId) ?? new Set<number>();
      for (const clientId of [...change.added, ...change.updated]) {
        tracked.add(clientId);
      }
      for (const clientId of change.removed) {
        tracked.delete(clientId);
      }
      this.connectionAwarenessClients.set(origin.connectionId, tracked);
    }

    const update = encodeChangedAwareness(this.awareness, changedClients);

    if (origin?.source === "local") {
      this.broadcast(MessageType.Awareness, update, origin.connectionId);
      void this.redis.publishAwareness(this.documentId, update).catch((error) => {
        console.warn("Redis awareness relay failed:", error);
      });
      return;
    }

    if (origin?.source === "redis") {
      this.broadcast(MessageType.Awareness, update);
      return;
    }

    this.broadcast(MessageType.Awareness, update);
    void this.redis.publishAwareness(this.documentId, update).catch((error) => {
      console.warn("Redis awareness relay failed:", error);
    });
  }

  private removeConnection(connectionId: string): void {
    const connection = this.clients.get(connectionId);
    if (!connection) {
      return;
    }

    this.clients.delete(connectionId);
    const awarenessClientIds = Array.from(this.connectionAwarenessClients.get(connectionId) ?? []);
    this.connectionAwarenessClients.delete(connectionId);
    removeConnectionAwareness(this.awareness, awarenessClientIds, connectionId);
  }

  private broadcast(type: MessageType, payload: Uint8Array, exceptConnectionId?: string): void {
    for (const [connectionId, connection] of this.clients) {
      if (connectionId === exceptConnectionId) {
        continue;
      }
      sendBinary(connection.ws, type, payload);
    }
  }

  private broadcastJson(type: MessageType, value: unknown): void {
    for (const connection of this.clients.values()) {
      sendJson(connection.ws, type, value);
    }
  }
}

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly loadingRooms = new Map<string, Promise<Room>>();

  constructor(
    private readonly db: PostgresDb,
    private readonly redis: RedisRelay,
    private readonly serverId: string,
    private readonly snapshotIntervalMs: number
  ) {}

  async join(documentId: string, ws: WebSocket, user: AuthUser, role: DocumentRole): Promise<void> {
    const room = await this.getOrCreateRoom(documentId);
    room.join(ws, user, role);
  }

  async encodeDocumentState(documentId: string): Promise<Uint8Array> {
    const room = await this.getOrCreateRoom(documentId);
    return room.encodeState();
  }

  async saveAll(): Promise<void> {
    await Promise.all(Array.from(this.rooms.values(), (room) => room.persistSnapshot()));
  }

  async close(): Promise<void> {
    await Promise.all(Array.from(this.rooms.values(), (room) => room.destroy()));
  }

  private async getOrCreateRoom(documentId: string): Promise<Room> {
    const existing = this.rooms.get(documentId);
    if (existing) {
      return existing;
    }

    const loading = this.loadingRooms.get(documentId);
    if (loading) {
      return loading;
    }

    const promise = this.loadRoom(documentId);
    this.loadingRooms.set(documentId, promise);
    try {
      const room = await promise;
      this.rooms.set(documentId, room);
      return room;
    } finally {
      this.loadingRooms.delete(documentId);
    }
  }

  private async loadRoom(documentId: string): Promise<Room> {
    const snapshot = await this.db.loadSnapshot(documentId);
    const pendingFromDb = await this.db.loadUpdatesAfterSeq(documentId, snapshot?.updateSeq ?? 0);
    const pendingFromRedis = snapshot
      ? await this.redis.readUpdatesAfter(documentId, snapshot.redisStreamId).catch((error) => {
          console.warn(`Redis stream replay failed for ${documentId}; using PostgreSQL updates only.`, error);
          return [];
        })
      : [];
    const redisPendingRecords = pendingFromRedis.map((entry) => ({
      id: snapshot?.updateSeq ?? 0,
      update: entry.update,
      redisStreamId: entry.streamId
    }));

    const room = new Room(
      documentId,
      this.db,
      this.redis,
      this.serverId,
      this.snapshotIntervalMs
    );
    room.load(snapshot, [...pendingFromDb, ...redisPendingRecords]);

    await this.redis.subscribe(documentId, (message) => {
      void room.applyRedisMessage(message).catch((error) => {
        console.error(`Failed to apply Redis message for ${documentId}`, error);
      });
    });

    return room;
  }
}
