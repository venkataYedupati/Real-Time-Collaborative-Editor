import { Redis } from "ioredis";

export type RedisRelayPayload = {
  type: "update" | "awareness";
  documentId: string;
  serverId: string;
  payload: string;
  streamId?: string | null;
};

export type RedisUpdateRecord = {
  streamId: string;
  update: Uint8Array;
};

type RelayHandler = (message: RedisRelayPayload) => void;

function toBase64(payload: Uint8Array): string {
  return Buffer.from(payload).toString("base64");
}

function fromBase64(payload: string): Uint8Array {
  return new Uint8Array(Buffer.from(payload, "base64"));
}

export class RedisRelay {
  private publisher: Redis | null = null;
  private subscriber: Redis | null = null;
  private commands: Redis | null = null;
  private readonly handlers = new Map<string, Set<RelayHandler>>();
  private enabled = false;

  constructor(
    private readonly redisUrl: string | undefined,
    private readonly serverId: string
  ) {}

  async connect(): Promise<void> {
    if (!this.redisUrl) {
      return;
    }

    const options = {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false
    } as const;

    this.publisher = new Redis(this.redisUrl, options);
    this.subscriber = new Redis(this.redisUrl, options);
    this.commands = new Redis(this.redisUrl, options);

    this.subscriber.on("message", (channel: string, raw: string) => {
      const documentId = channel.replace(/^doc:/, "");
      const channelHandlers = this.handlers.get(documentId);
      if (!channelHandlers?.size) {
        return;
      }

      try {
        const message = JSON.parse(raw) as RedisRelayPayload;
        if (message.serverId === this.serverId) {
          return;
        }
        for (const handler of channelHandlers) {
          handler(message);
        }
      } catch (error) {
        console.error("Failed to parse Redis relay message", error);
      }
    });

    for (const client of [this.publisher, this.subscriber, this.commands]) {
      client.on("error", (error: Error) => {
        console.warn("Redis connection error:", error.message);
      });
    }

    try {
      await Promise.all([
        this.publisher.connect(),
        this.subscriber.connect(),
        this.commands.connect()
      ]);
      this.enabled = true;
    } catch (error) {
      this.enabled = false;
      console.warn("Redis unavailable; running in single-instance mode.");
    }
  }

  async close(): Promise<void> {
    await Promise.allSettled([
      this.publisher?.quit(),
      this.subscriber?.quit(),
      this.commands?.quit()
    ]);
  }

  async subscribe(documentId: string, handler: RelayHandler): Promise<void> {
    if (!this.enabled || !this.subscriber) {
      return;
    }

    const handlers = this.handlers.get(documentId) ?? new Set<RelayHandler>();
    handlers.add(handler);
    this.handlers.set(documentId, handlers);

    if (handlers.size === 1) {
      await this.subscriber.subscribe(`doc:${documentId}`);
    }
  }

  async unsubscribe(documentId: string, handler: RelayHandler): Promise<void> {
    const handlers = this.handlers.get(documentId);
    if (!handlers) {
      return;
    }

    handlers.delete(handler);
    if (handlers.size === 0) {
      this.handlers.delete(documentId);
      if (this.enabled && this.subscriber) {
        await this.subscriber.unsubscribe(`doc:${documentId}`);
      }
    }
  }

  async publishUpdate(documentId: string, update: Uint8Array): Promise<string | null> {
    if (!this.enabled || !this.publisher || !this.commands) {
      return null;
    }

    const payload = toBase64(update);
    const streamKey = `doc:${documentId}:updates`;
    const streamId = await this.commands.xadd(
      streamKey,
      "MAXLEN",
      "~",
      "10000",
      "*",
      "update",
      payload,
      "serverId",
      this.serverId
    );

    const message: RedisRelayPayload = {
      type: "update",
      documentId,
      serverId: this.serverId,
      payload,
      streamId
    };
    await this.publisher.publish(`doc:${documentId}`, JSON.stringify(message));
    return streamId;
  }

  async publishAwareness(documentId: string, update: Uint8Array): Promise<void> {
    if (!this.enabled || !this.publisher) {
      return;
    }

    const message: RedisRelayPayload = {
      type: "awareness",
      documentId,
      serverId: this.serverId,
      payload: toBase64(update)
    };
    await this.publisher.publish(`doc:${documentId}`, JSON.stringify(message));
  }

  async readUpdatesAfter(documentId: string, streamId: string): Promise<RedisUpdateRecord[]> {
    if (!this.enabled || !this.commands) {
      return [];
    }

    const rows = await this.commands.xrange(
      `doc:${documentId}:updates`,
      `(${streamId}`,
      "+",
      "COUNT",
      10000
    ) as Array<[string, string[]]>;

    return rows.flatMap(([id, entries]) => {
      const updateIndex = entries.indexOf("update");
      if (updateIndex === -1) {
        return [];
      }

      return [{
        streamId: id,
        update: fromBase64(entries[updateIndex + 1])
      }];
    });
  }

  decodePayload(payload: string): Uint8Array {
    return fromBase64(payload);
  }
}
