import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { SignOptions } from "jsonwebtoken";
import type { AuthUser } from "../types.js";

export type AccessTokenPayload = AuthUser & {
  sub: string;
  type: "access";
};

const defaultAccessTokenTtl = process.env.ACCESS_TOKEN_TTL ?? "15m";
const defaultRefreshDays = Number(process.env.REFRESH_TOKEN_DAYS ?? 30);

export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("JWT_SECRET must be set to at least 16 characters");
  }
  return secret;
}

export function signAccessToken(user: AuthUser, secret = jwtSecret()): string {
  const payload: AccessTokenPayload = {
    ...user,
    sub: user.id,
    type: "access"
  };

  const options: SignOptions = {
    expiresIn: defaultAccessTokenTtl as SignOptions["expiresIn"],
    audience: "collab-editor",
    issuer: "collab-editor-api"
  };

  return jwt.sign(payload, secret, options);
}

export function verifyAccessToken(token: string, secret = jwtSecret()): AccessTokenPayload {
  const decoded = jwt.verify(token, secret, {
    audience: "collab-editor",
    issuer: "collab-editor-api"
  });

  if (!decoded || typeof decoded === "string" || decoded.type !== "access") {
    throw new Error("Invalid access token");
  }

  return decoded as AccessTokenPayload;
}

export function createRefreshToken(): string {
  return crypto.randomBytes(48).toString("base64url");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function refreshExpiresAt(days = defaultRefreshDays): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}
