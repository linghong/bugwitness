import { NextResponse } from "next/server";
import { runAgent, type ChatMessage } from "@/lib/agent";
import type { Cart } from "@/lib/shop";
import { witness } from "@/lib/witness";

export const maxDuration = 60;

// Very small in-memory rate limit (per server instance) to keep the public demo from being spammed.
const hits = new Map<string, { n: number; reset: number }>();
function limited(ip: string) {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || h.reset < now) {
    hits.set(ip, { n: 1, reset: now + 60_000 });
    return false;
  }
  return ++h.n > 20;
}

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (limited(ip)) return NextResponse.json({ error: "Too many requests, slow down a little." }, { status: 429 });

  const { messages, cart, witnessState } = (await req.json()) as {
    messages: ChatMessage[];
    cart: Cart;
    witnessState?: string;
  };
  if (!Array.isArray(messages) || !messages.length) return NextResponse.json({ error: "No messages" }, { status: 400 });

  const session = witness.session({ state: witnessState });
  try {
    const out = await runAgent({ messages: messages.slice(-20), cart, session });
    return NextResponse.json({ ...out, witnessState: session.exportState() });
  } catch (err) {
    session.recordError(err, { route: "/api/chat" });
    console.error("[demo] chat failed:", err);
    return NextResponse.json(
      { error: "The assistant is unavailable right now.", witnessState: session.exportState() },
      { status: 500 },
    );
  }
}
