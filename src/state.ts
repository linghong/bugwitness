import { createHmac, timingSafeEqual } from "node:crypto";
import type { TraceEvent } from "./types";

/**
 * Serverless backends (Vercel, Lambda) forget memory between requests, so a
 * session's trace can be exported as a signed string, handed to the client,
 * and passed back on the next request. The HMAC stops clients from forging
 * evidence.
 */

interface StatePayload {
  v: 1;
  sessionId: string;
  events: TraceEvent[];
}

const b64url = (buf: Buffer) => buf.toString("base64url");

export function encodeState(payload: Omit<StatePayload, "v">, secret?: string): string {
  const body = b64url(Buffer.from(JSON.stringify({ v: 1, ...payload })));
  if (!secret) return body;
  const sig = b64url(createHmac("sha256", secret).update(body).digest());
  return `${body}.${sig}`;
}

export function decodeState(token: string, secret?: string): Omit<StatePayload, "v"> | null {
  try {
    const [body, sig] = token.split(".");
    if (!body) return null;
    if (secret) {
      if (!sig) return null;
      const expected = createHmac("sha256", secret).update(body).digest();
      const actual = Buffer.from(sig, "base64url");
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
    }
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as StatePayload;
    if (parsed.v !== 1 || !Array.isArray(parsed.events)) return null;
    return { sessionId: parsed.sessionId, events: parsed.events };
  } catch {
    return null;
  }
}
