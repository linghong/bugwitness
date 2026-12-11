"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CATALOG, type Cart } from "@/lib/shop";

type Summary = {
  lines: { productId: string; name: string; unitPrice: number | null; quantity: number; lineTotal: number }[];
  subtotal: number;
  coupon: string | null;
  discountPercent: number;
  discount: number;
  giftWrap: boolean;
  total: number;
};

type ChatItem =
  | { kind: "msg"; role: "user" | "assistant"; content: string }
  | { kind: "tool"; tool: string; ok: boolean }
  | { kind: "bug"; url?: string; duplicate?: boolean };

type TraceEvent = { type: string; tool?: string; ok?: boolean; role?: string; content?: string; caller?: string; message?: string; error?: { message: string } };

const REPORTS_URL = process.env.NEXT_PUBLIC_REPORTS_URL;
const money = (n: number | null | undefined) => (n == null ? "—" : `$${n.toFixed(2)}`);

/** Reads (but cannot forge) the signed BugWitness state just to show what is captured. */
function decodeTrace(state: string | null): TraceEvent[] {
  if (!state) return [];
  try {
    const body = state.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/");
    const json = new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)));
    return JSON.parse(json).events ?? [];
  } catch {
    return [];
  }
}

export default function Home() {
  const [cart, setCart] = useState<Cart>({ items: [] });
  const [summary, setSummary] = useState<Summary | null>(null);
  const [witnessState, setWitnessState] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [coupon, setCoupon] = useState("");
  const [busy, setBusy] = useState(false);

  const [chat, setChat] = useState<ChatItem[]>([
    { kind: "msg", role: "assistant", content: "Hi! I'm Piney 🌲 I can help you find gear, apply coupons and check out. What are you shopping for?" },
  ]);
  const [input, setInput] = useState("");
  const [thinking, setThinking] = useState(false);
  const msgsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    msgsRef.current?.scrollTo({ top: msgsRef.current.scrollHeight, behavior: "smooth" });
  }, [chat, thinking]);

  const trace = useMemo(() => decodeTrace(witnessState), [witnessState]);

  async function shopAction(action: string, args: Record<string, unknown> = {}) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/shop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, args, cart, witnessState }),
      });
      const data = await res.json();
      if (data.witnessState) setWitnessState(data.witnessState);
      if (!res.ok) return setNotice({ kind: "err", text: data.error ?? "Something went wrong." });
      const r = data.result;
      if (r?.error) return setNotice({ kind: "err", text: r.error });
      if (action === "checkout") {
        setCart({ items: [] });
        setSummary(null);
        setNotice({ kind: "ok", text: `Order ${r.orderId} confirmed — charged ${money(r.charged)}.` });
      } else {
        setCart(r.cart);
        setSummary(r.summary);
      }
    } finally {
      setBusy(false);
    }
  }

  async function send(text: string) {
    if (!text.trim() || thinking) return;
    const next: ChatItem[] = [...chat, { kind: "msg", role: "user", content: text.trim() }];
    setChat(next);
    setInput("");
    setThinking(true);
    try {
      const messages = next.filter((c): c is Extract<ChatItem, { kind: "msg" }> => c.kind === "msg").map(({ role, content }) => ({ role, content }));
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages, cart, witnessState }),
      });
      const data = await res.json();
      if (data.witnessState) setWitnessState(data.witnessState);
      if (!res.ok) {
        setChat((c) => [...c, { kind: "msg", role: "assistant", content: data.error ?? "Sorry, something went wrong." }]);
        return;
      }
      const extra: ChatItem[] = [];
      for (const e of data.events ?? []) {
        if (e.type === "tool") extra.push({ kind: "tool", tool: e.tool, ok: e.ok });
        if (e.type === "bug_reported") extra.push({ kind: "bug", url: e.url, duplicate: e.duplicate });
      }
      setChat((c) => [...c, ...extra, { kind: "msg", role: "assistant", content: data.reply }]);
      setCart(data.cart);
      setSummary(data.summary?.lines?.length ? data.summary : null);
    } finally {
      setThinking(false);
    }
  }

  return (
    <div className="shell">
      <main>
        <header className="top">
          <div className="logo">
            🌲 Pinecone Supply Co. <span className="badge">BugWitness demo</span>
          </div>
          {REPORTS_URL && (
            <a className="reports" href={REPORTS_URL} target="_blank" rel="noreferrer">
              🐞 See bug reports filed by the AI →
            </a>
          )}
        </header>

        <section className="grid">
          {CATALOG.map((p) => (
            <div className="card" key={p.id} data-testid={`product-${p.id}`}>
              <div className="emoji">{p.emoji}</div>
              <div className="name">{p.name}</div>
              <div className="desc">{p.description}</div>
              <div className="row">
                <span className="price">{money(p.price)}</span>
                <button className="btn" disabled={busy} onClick={() => shopAction("add_to_cart", { productId: p.id })}>
                  Add
                </button>
              </div>
            </div>
          ))}
        </section>

        <section className="cart" data-testid="cart">
          <h2>🛒 Your cart</h2>
          {!summary || !summary.lines.length ? (
            <p style={{ color: "var(--muted)", margin: 0 }}>Your cart is empty.</p>
          ) : (
            <>
              <table>
                <tbody>
                  {summary.lines.map((l) => (
                    <tr key={l.productId}>
                      <td>{l.name} × {l.quantity}</td>
                      <td className="num">{money(l.lineTotal)}</td>
                      <td className="num">
                        <button className="btn ghost" style={{ padding: "2px 8px" }} onClick={() => shopAction("remove_from_cart", { productId: l.productId })}>✕</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="totals">
                <span>Subtotal</span><span>{money(summary.subtotal)}</span>
                {summary.coupon && (<><span>Coupon {summary.coupon} (−{summary.discountPercent}%)</span><span>−{money(summary.discount)}</span></>)}
                {summary.giftWrap && (<><span>Gift wrap</span><span>{money(6)}</span></>)}
                <span className="grand">Total</span><span className="grand" data-testid="total">{money(summary.total)}</span>
              </div>
              <div className="cart-actions">
                <input type="text" placeholder="Coupon code" value={coupon} onChange={(e) => setCoupon(e.target.value)} />
                <button className="btn ghost" disabled={busy || !coupon} onClick={() => shopAction("apply_coupon", { code: coupon })}>Apply</button>
                <label style={{ fontSize: 14, display: "flex", gap: 6, alignItems: "center" }}>
                  <input type="checkbox" checked={!!cart.giftWrap} onChange={(e) => shopAction("set_gift_wrap", { enabled: e.target.checked })} />
                  Gift wrap (+$6)
                </label>
                <button className="btn" disabled={busy} onClick={() => shopAction("checkout")} data-testid="checkout">Checkout</button>
              </div>
            </>
          )}
          {notice && <div className={`notice ${notice.kind}`} data-testid="notice">{notice.text}</div>}
        </section>
      </main>

      <aside className="chat">
        <div className="chat-head">
          <div>
            <div className="who">Piney · shopping assistant</div>
            <div className="sub">AI agent with BugWitness</div>
          </div>
        </div>
        <div className="msgs" ref={msgsRef} data-testid="messages">
          {chat.map((c, i) =>
            c.kind === "msg" ? (
              <div key={i} className={`msg ${c.role}`}>{c.content}</div>
            ) : c.kind === "tool" ? (
              <div key={i} className={`toolchip ${c.ok ? "" : "fail"}`}>{c.ok ? "🔧" : "❌"} {c.tool}</div>
            ) : (
              <div key={i} className="bugcard" data-testid="bugcard">
                🐞 BugWitness {c.duplicate ? "added this to an existing" : "filed a new"} bug report
                {c.url ? <> — <a href={c.url} target="_blank" rel="noreferrer">{c.url.replace(/^https:\/\/github.com\//, "")}</a></> : " (local console)"}
              </div>
            ),
          )}
          {thinking && <div className="msg assistant typing">Piney is thinking…</div>}
        </div>
        <details className="evidence">
          <summary>🔍 BugWitness evidence captured: {trace.length} events</summary>
          <ol>
            {trace.map((e, i) => (
              <li key={i} className={e.type === "tool_call" && !e.ok ? "fail" : e.type === "error" ? "fail" : ""}>
                {e.type === "message" ? `${e.role}: ${(e.content ?? "").slice(0, 70)}` :
                  e.type === "tool_call" ? `${e.ok ? "✓" : "✗"} ${e.caller}:${e.tool}${e.error ? ` — ${e.error.message}` : ""}` :
                  e.type === "error" ? `error: ${e.error?.message}` : `${e.type}: ${e.message ?? ""}`}
              </li>
            ))}
          </ol>
        </details>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <input data-testid="chat-input" placeholder="Ask Piney anything…" value={input} onChange={(e) => setInput(e.target.value)} />
          <button className="btn" disabled={thinking || !input.trim()}>Send</button>
        </form>
      </aside>
    </div>
  );
}
