import { toOpenAITool, type WitnessSession } from "bugwitness";
import * as shop from "./shop";
import type { Cart } from "./shop";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AgentEvent {
  type: "bug_reported" | "report_declined" | "tool";
  tool?: string;
  ok?: boolean;
  url?: string;
  duplicate?: boolean;
  reason?: string;
}

const SYSTEM_PROMPT = `You are Piney, the friendly shopping assistant for Pinecone Supply Co., an outdoor gear store.
Help customers find products, manage their cart, apply coupons and check out, using your tools.
Keep replies short (1-3 sentences) and warm.

Quality duty: you are also the store's eyes for bugs.
- If a tool fails, or a result looks wrong or inconsistent (e.g. a discount that makes the total
  go UP, a missing or null price, a total that does not add up), tell the customer plainly that this
  looks like a bug on our side — do not blame them, and do not pretend it worked.
- If the customer complains something is broken, believe them and check the evidence you have.
- In both cases, offer to report it to our developers. Ask: "May I send a bug report to our team?"
  Only after the customer agrees, call report_bug with userConsented=true. Use trigger
  "user_complaint" if the customer raised it, "agent_observation" if you noticed it first.
  Put the customer's own words in userDescription. You don't need to copy technical details;
  BugWitness attaches the evidence automatically.
- After reporting, thank them and share the issue link if one is returned.
Never invent order numbers or prices.`;

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
  type: "function" as const,
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});

const TOOLS = [
  fn("search_products", "Search the catalog. Empty query lists everything.", { query: { type: "string" } }, ["query"]),
  fn("add_to_cart", "Add a product to the cart.", { productId: { type: "string" }, quantity: { type: "integer", minimum: 1 } }, ["productId", "quantity"]),
  fn("remove_from_cart", "Remove a product from the cart.", { productId: { type: "string" } }, ["productId"]),
  fn("view_cart", "Show cart lines, subtotal, discount and total.", {}),
  fn("apply_coupon", "Apply a coupon code to the cart.", { code: { type: "string" } }, ["code"]),
  fn("set_gift_wrap", "Turn gift wrapping on or off ($6).", { enabled: { type: "boolean" } }, ["enabled"]),
  fn("checkout", "Place the order for the current cart (payment method on file).", {}),
];

type OpenAIMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export async function runAgent(opts: {
  messages: ChatMessage[];
  cart: Cart;
  session: WitnessSession;
}): Promise<{ reply: string; cart: Cart; summary: ReturnType<typeof shop.cartSummary>; events: AgentEvent[] }> {
  const { session } = opts;
  let cart = opts.cart;
  const events: AgentEvent[] = [];

  const last = opts.messages[opts.messages.length - 1];
  if (last?.role === "user") session.recordMessage("user", last.content);

  // Every shop tool is wrapped by BugWitness: inputs, outputs, errors and timings are recorded.
  const tools = session.wrapTools({
    search_products: async (a: { query: string }) => ({ results: shop.searchProducts(a.query) }),
    add_to_cart: async (a: { productId: string; quantity: number }) => {
      cart = shop.addToCart(cart, a.productId, a.quantity);
      return shop.cartSummary(cart);
    },
    remove_from_cart: async (a: { productId: string }) => {
      cart = shop.removeFromCart(cart, a.productId);
      return shop.cartSummary(cart);
    },
    view_cart: async () => shop.cartSummary(cart),
    apply_coupon: async (a: { code: string }) => {
      const r = shop.applyCoupon(cart, a.code);
      cart = r.cart;
      return r.error ? { error: r.error } : r.summary;
    },
    set_gift_wrap: async (a: { enabled: boolean }) => {
      cart = shop.setGiftWrap(cart, a.enabled);
      return shop.cartSummary(cart);
    },
    checkout: async () => {
      const r = shop.checkout(cart);
      if (!("error" in r)) cart = { items: [] };
      return r;
    },
  });
  const reportBug = session.reportBugTool();

  const messages: OpenAIMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...opts.messages.slice(-20).map((m) => ({ role: m.role, content: m.content }) as OpenAIMessage),
  ];

  for (let step = 0; step < 8; step++) {
    const completion = await openai({ messages, tools: [...TOOLS, toOpenAITool(reportBug.definition)] });
    const msg = completion.choices[0]!.message;
    messages.push({ role: "assistant", content: msg.content ?? null, tool_calls: msg.tool_calls });

    if (!msg.tool_calls?.length) {
      const reply = msg.content ?? "";
      session.recordMessage("assistant", reply);
      return { reply, cart, summary: shop.cartSummary(cart), events };
    }

    for (const call of msg.tool_calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* leave empty */
      }
      let result: unknown;
      if (call.function.name === "report_bug") {
        const r = await reportBug.execute(args);
        events.push(r.reported
          ? { type: "bug_reported", url: r.url, duplicate: r.results.some((x) => x.duplicate) }
          : { type: "report_declined", reason: r.reason });
        result = { reported: r.reported, issueUrl: r.url, duplicateOfExisting: r.results.some((x) => x.duplicate), reason: r.reason };
      } else {
        const impl = (tools as Record<string, (a: unknown) => Promise<unknown>>)[call.function.name];
        try {
          result = impl ? await impl(args) : { error: `Unknown tool ${call.function.name}` };
          events.push({ type: "tool", tool: call.function.name, ok: !(result && typeof result === "object" && "error" in result) });
        } catch (err) {
          // The customer-facing agent only sees a generic failure (like a real 500);
          // BugWitness already captured the real error + stack trace.
          result = { error: "Internal server error (500). The operation did not complete." };
          events.push({ type: "tool", tool: call.function.name, ok: false });
          console.error(`[demo] tool ${call.function.name} failed:`, (err as Error).message);
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  const fallback = "Sorry, I got a bit tangled up there. Could you try that again?";
  session.recordMessage("assistant", fallback);
  return { reply: fallback, cart, summary: shop.cartSummary(cart), events };
}

async function openai(body: { messages: OpenAIMessage[]; tools: unknown[] }) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: process.env.OPENAI_MODEL ?? "gpt-4o-mini", ...body, parallel_tool_calls: false }),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as { choices: Array<{ message: { content: string | null; tool_calls?: ToolCall[] } }> };
}
