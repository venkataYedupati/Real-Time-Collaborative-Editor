import "dotenv/config";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { PostgresDb } from "./db/postgres.js";
import { RedisRelay } from "./redis/pubsub.js";
import { handleApiRequest } from "./http/api.js";
import { RoomManager } from "./ws/room.js";
import { attachWebSocketServer } from "./ws/handler.js";

const port = Number(process.env.PORT ?? 4000);
const databaseUrl = process.env.DATABASE_URL ?? "postgres://collab:collab@localhost:5432/collab_editor";
const serverId = process.env.SERVER_ID ?? randomUUID();
const snapshotIntervalMs = Number(process.env.SNAPSHOT_INTERVAL_MS ?? 30_000);

async function main(): Promise<void> {
  const db = new PostgresDb(databaseUrl);
  await db.init();

  const redis = new RedisRelay(process.env.REDIS_URL, serverId);
  await redis.connect();

  const roomManager = new RoomManager(db, redis, serverId, snapshotIntervalMs);
  const server = http.createServer((req, res) => {
    void handleApiRequest(req, res, db, roomManager);
  });
  const wss = attachWebSocketServer(server, db, roomManager);

  const shutdown = async (signal: string) => {
    console.log(`${signal} received; flushing snapshots and closing connections.`);
    server.close();
    wss.close();
    await roomManager.saveAll();
    await roomManager.close();
    await redis.close();
    await db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  server.listen(port, () => {
    console.log(`Collab editor API + WS server listening on http://localhost:${port}`);
    console.log(`Server id: ${serverId}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
