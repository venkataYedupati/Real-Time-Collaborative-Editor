import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { Pool, type PoolClient, type QueryResultRow } from "pg";
import type { AuthUser, DocumentRole, DocumentSummary } from "../types.js";
import { hashToken, refreshExpiresAt } from "../auth/jwt.js";

export type SnapshotRecord = {
  state: Uint8Array;
  updateSeq: number;
  redisStreamId: string;
};

export type PendingUpdateRecord = {
  id: number;
  update: Uint8Array;
  redisStreamId: string | null;
};

export type DocumentAccess = {
  id: string;
  title: string;
  role: DocumentRole;
  ownerId: string;
};

export class PostgresDb {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  async init(): Promise<void> {
    const schemaPath = fileURLToPath(new URL("./schema.sql", import.meta.url));
    const schema = await fs.readFile(schemaPath, "utf8");
    await this.pool.query(schema);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async query<T extends QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query<T>(text, params);
    return result.rows;
  }

  private async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async createUser(email: string, name: string, password: string): Promise<AuthUser> {
    const passwordHash = await bcrypt.hash(password, 12);
    const rows = await this.query<AuthUser>(
      `
      INSERT INTO users (email, name, password_hash)
      VALUES (lower($1), $2, $3)
      RETURNING id, email, name
      `,
      [email, name, passwordHash]
    );
    return rows[0];
  }

  async verifyPassword(email: string, password: string): Promise<AuthUser | null> {
    const rows = await this.query<AuthUser & { password_hash: string }>(
      `
      SELECT id, email, name, password_hash
      FROM users
      WHERE email = lower($1)
      `,
      [email]
    );

    const user = rows[0];
    if (!user) {
      return null;
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      return null;
    }

    return { id: user.id, email: user.email, name: user.name };
  }

  async findUserByEmail(email: string): Promise<AuthUser | null> {
    const rows = await this.query<AuthUser>(
      "SELECT id, email, name FROM users WHERE email = lower($1)",
      [email]
    );
    return rows[0] ?? null;
  }

  async findUserById(userId: string): Promise<AuthUser | null> {
    const rows = await this.query<AuthUser>(
      "SELECT id, email, name FROM users WHERE id = $1",
      [userId]
    );
    return rows[0] ?? null;
  }

  async storeRefreshToken(userId: string, refreshToken: string): Promise<Date> {
    const expiresAt = refreshExpiresAt();
    await this.query(
      `
      INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
      VALUES ($1, $2, $3)
      `,
      [userId, hashToken(refreshToken), expiresAt]
    );
    return expiresAt;
  }

  async consumeRefreshToken(refreshToken: string): Promise<{ user: AuthUser; compromised: false } | { user: null; compromised: true; userId: string } | null> {
    return this.transaction(async (client) => {
      const tokenHash = hashToken(refreshToken);

      // Look up the token regardless of revocation status so we can detect
      // re-use of an already-rotated token — a reliable signal of token theft.
      const result = await client.query<AuthUser & { token_id: string; revoked: boolean }>(
        `
        SELECT rt.id AS token_id,
               rt.revoked_at IS NOT NULL AS revoked,
               u.id, u.email, u.name
        FROM refresh_tokens rt
        JOIN users u ON u.id = rt.user_id
        WHERE rt.token_hash = $1
          AND rt.expires_at > now()
        FOR UPDATE
        `,
        [tokenHash]
      );

      const row = result.rows[0];
      if (!row) {
        // Token not found or already expired — invalid, no special action needed.
        return null;
      }

      if (row.revoked) {
        // A previously-rotated token was replayed. This means the original
        // refresh token was stolen and used by a third party after the
        // legitimate user already rotated it. Revoke ALL active tokens for
        // this user so both the attacker and the legitimate session are
        // forced to re-authenticate.
        await client.query(
          "UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
          [row.id]
        );
        return { user: null, compromised: true, userId: row.id };
      }

      // Normal rotation: revoke this token and return the user so the caller
      // can issue a fresh token.
      await client.query(
        "UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1",
        [row.token_id]
      );

      return { user: { id: row.id, email: row.email, name: row.name }, compromised: false };
    });
  }

  async revokeAllUserTokens(userId: string): Promise<void> {
    await this.query(
      "UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
      [userId]
    );
  }

  async createDocument(userId: string, title: string, initialState: Uint8Array): Promise<DocumentSummary> {
    return this.transaction(async (client) => {
      const docResult = await client.query<{
        id: string;
        title: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        INSERT INTO documents (owner_id, title, metadata)
        VALUES ($1, $2, jsonb_build_object('title', $2))
        RETURNING id, title, created_at, updated_at
        `,
        [userId, title]
      );
      const doc = docResult.rows[0];

      await client.query(
        `
        INSERT INTO document_permissions (document_id, user_id, role)
        VALUES ($1, $2, 'owner')
        `,
        [doc.id, userId]
      );

      await client.query(
        `
        INSERT INTO document_snapshots (document_id, state, update_seq, redis_stream_id)
        VALUES ($1, $2, 0, '0-0')
        `,
        [doc.id, Buffer.from(initialState)]
      );

      return {
        id: doc.id,
        title: doc.title,
        role: "owner",
        createdAt: doc.created_at.toISOString(),
        updatedAt: doc.updated_at.toISOString(),
        ownerName: "You"
      };
    });
  }

  async listDocuments(userId: string): Promise<DocumentSummary[]> {
    const rows = await this.query<{
      id: string;
      title: string;
      role: DocumentRole;
      created_at: Date;
      updated_at: Date;
      owner_name: string;
    }>(
      `
      SELECT d.id, d.title, p.role, d.created_at, d.updated_at, u.name AS owner_name
      FROM documents d
      JOIN document_permissions p ON p.document_id = d.id
      JOIN users u ON u.id = d.owner_id
      WHERE p.user_id = $1
        AND d.deleted_at IS NULL
      ORDER BY d.updated_at DESC
      `,
      [userId]
    );

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      role: row.role,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      ownerName: row.owner_name
    }));
  }

  async getDocumentForUser(documentId: string, userId: string): Promise<DocumentAccess | null> {
    const rows = await this.query<{
      id: string;
      title: string;
      role: DocumentRole;
      owner_id: string;
    }>(
      `
      SELECT d.id, d.title, p.role, d.owner_id
      FROM documents d
      JOIN document_permissions p ON p.document_id = d.id
      WHERE d.id = $1
        AND p.user_id = $2
        AND d.deleted_at IS NULL
      `,
      [documentId, userId]
    );

    const row = rows[0];
    return row
      ? { id: row.id, title: row.title, role: row.role, ownerId: row.owner_id }
      : null;
  }

  async renameDocument(documentId: string, userId: string, title: string): Promise<void> {
    await this.query(
      `
      UPDATE documents d
      SET title = $3,
          metadata = jsonb_set(d.metadata, '{title}', to_jsonb($3::text), true),
          updated_at = now()
      FROM document_permissions p
      WHERE p.document_id = d.id
        AND d.id = $1
        AND p.user_id = $2
        AND p.role IN ('owner', 'editor')
        AND d.deleted_at IS NULL
      `,
      [documentId, userId, title]
    );
  }

  async deleteDocument(documentId: string, userId: string): Promise<boolean> {
    const rows = await this.query<{ id: string }>(
      `
      UPDATE documents
      SET deleted_at = now(), updated_at = now()
      WHERE id = $1
        AND owner_id = $2
        AND deleted_at IS NULL
      RETURNING id
      `,
      [documentId, userId]
    );
    return rows.length > 0;
  }

  async shareDocument(
    documentId: string,
    ownerId: string,
    collaboratorEmail: string,
    role: Exclude<DocumentRole, "owner">
  ): Promise<AuthUser | null> {
    return this.transaction(async (client) => {
      const ownerCheck = await client.query(
        `
        SELECT 1
        FROM documents
        WHERE id = $1
          AND owner_id = $2
          AND deleted_at IS NULL
        `,
        [documentId, ownerId]
      );

      if (ownerCheck.rowCount === 0) {
        return null;
      }

      const userResult = await client.query<AuthUser>(
        "SELECT id, email, name FROM users WHERE email = lower($1)",
        [collaboratorEmail]
      );
      const user = userResult.rows[0];
      if (!user) {
        return null;
      }

      await client.query(
        `
        INSERT INTO document_permissions (document_id, user_id, role)
        VALUES ($1, $2, $3)
        ON CONFLICT (document_id, user_id)
        DO UPDATE SET role = EXCLUDED.role
        `,
        [documentId, user.id, role]
      );

      return user;
    });
  }

  async loadSnapshot(documentId: string): Promise<SnapshotRecord | null> {
    const rows = await this.query<{
      state: Buffer;
      update_seq: string;
      redis_stream_id: string;
    }>(
      `
      SELECT state, update_seq, redis_stream_id
      FROM document_snapshots
      WHERE document_id = $1
      `,
      [documentId]
    );

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      state: new Uint8Array(row.state),
      updateSeq: Number(row.update_seq),
      redisStreamId: row.redis_stream_id
    };
  }

  async loadUpdatesAfterSeq(documentId: string, updateSeq: number): Promise<PendingUpdateRecord[]> {
    const rows = await this.query<{
      id: string;
      update: Buffer;
      redis_stream_id: string | null;
    }>(
      `
      SELECT id, update, redis_stream_id
      FROM document_updates
      WHERE document_id = $1
        AND id > $2
      ORDER BY id ASC
      `,
      [documentId, updateSeq]
    );

    return rows.map((row) => ({
      id: Number(row.id),
      update: new Uint8Array(row.update),
      redisStreamId: row.redis_stream_id
    }));
  }

  async appendUpdate(
    documentId: string,
    update: Uint8Array,
    serverId: string,
    redisStreamId: string | null
  ): Promise<number> {
    const rows = await this.query<{ id: string }>(
      `
      INSERT INTO document_updates (document_id, update, server_id, redis_stream_id)
      VALUES ($1, $2, $3, $4)
      RETURNING id
      `,
      [documentId, Buffer.from(update), serverId, redisStreamId]
    );
    return Number(rows[0].id);
  }

  async saveSnapshot(
    documentId: string,
    state: Uint8Array,
    updateSeq: number,
    redisStreamId: string
  ): Promise<void> {
    await this.query(
      `
      INSERT INTO document_snapshots (document_id, state, update_seq, redis_stream_id, saved_at)
      VALUES ($1, $2, $3, $4, now())
      ON CONFLICT (document_id)
      DO UPDATE SET
        state = EXCLUDED.state,
        update_seq = GREATEST(document_snapshots.update_seq, EXCLUDED.update_seq),
        redis_stream_id = EXCLUDED.redis_stream_id,
        saved_at = now()
      `,
      [documentId, Buffer.from(state), updateSeq, redisStreamId]
    );

    await this.query(
      "UPDATE documents SET updated_at = now() WHERE id = $1",
      [documentId]
    );
  }

  async saveVersion(
    documentId: string,
    userId: string,
    name: string,
    state: Uint8Array
  ): Promise<{ id: string; name: string; createdAt: string }> {
    const rows = await this.query<{ id: string; name: string; created_at: Date }>(
      `
      INSERT INTO document_versions (document_id, name, state, created_by)
      VALUES ($1, $2, $3, $4)
      RETURNING id, name, created_at
      `,
      [documentId, name, Buffer.from(state), userId]
    );
    const row = rows[0];
    return { id: row.id, name: row.name, createdAt: row.created_at.toISOString() };
  }

  async listVersions(documentId: string, userId: string): Promise<Array<{
    id: string;
    name: string;
    createdBy: string | null;
    createdAt: string;
  }>> {
    const rows = await this.query<{
      id: string;
      name: string;
      created_by: string | null;
      created_at: Date;
    }>(
      `
      SELECT v.id, v.name, u.name AS created_by, v.created_at
      FROM document_versions v
      JOIN document_permissions p ON p.document_id = v.document_id
      LEFT JOIN users u ON u.id = v.created_by
      WHERE v.document_id = $1
        AND p.user_id = $2
      ORDER BY v.created_at DESC
      `,
      [documentId, userId]
    );

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      createdBy: row.created_by,
      createdAt: row.created_at.toISOString()
    }));
  }
}
