import assert from "node:assert/strict";
import { test } from "node:test";
import { createBugWitness, redactString, renderMarkdown, type BugReport, type Sink } from "../src/index";

function memorySink() {
  const reports: BugReport[] = [];
  const sink: Sink = {
    name: "memory",
    async send(r) {
      reports.push(r);
      return { sink: "memory", ok: true, url: `https://example.test/issues/${reports.length}` };
    },
  };
  return { sink, reports };
}

test("wrapTools records successful and failing calls and re-throws errors", async () => {
  const { sink } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  const tools = s.wrapTools({
    add: async (x: { a: number; b: number }) => ({ sum: x.a + x.b }),
    boom: async () => {
      throw new TypeError("price is undefined");
    },
  });
  assert.deepEqual(await tools.add({ a: 1, b: 2 }), { sum: 3 });
  await assert.rejects(() => tools.boom(), /price is undefined/);
  const calls = s.events.filter((e) => e.type === "tool_call");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.type === "tool_call" && calls[1]!.ok, false);
});

test("report requires consent, then sends evidence to sinks", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  s.recordMessage("user", "checkout is broken!!");
  await s.wrap("checkout", async () => { throw new Error("payment failed"); })().catch(() => {});

  const denied = await s.report({ title: "Checkout fails", trigger: "user_complaint", agentObservation: "500" });
  assert.equal(denied.reported, false);
  assert.match(denied.reason!, /consent/i);

  const ok = await s.report({ title: "Checkout fails", trigger: "user_complaint", agentObservation: "500", userConsented: true });
  assert.equal(ok.reported, true);
  assert.equal(ok.url, "https://example.test/issues/1");
  assert.equal(reports[0]!.evidence.failedToolCalls[0]!.error!.message, "payment failed");
  assert.match(renderMarkdown(reports[0]!), /payment failed/);
});

test("personal data and secrets are redacted before reaching sinks", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  s.recordMessage("user", "I'm jane@example.com, card 4242 4242 4242 4242, call 415-555-0132");
  await s.wrap("pay", async (_x: unknown) => ({ ok: true }))({ password: "hunter2", apiKey: "sk-abcdefghijklmnopqrstuvwx" });
  await s.report({ title: "x", trigger: "manual", agentObservation: "y", userConsented: true });
  const json = JSON.stringify(reports[0]);
  for (const leaked of ["jane@example.com", "4242 4242", "415-555-0132", "hunter2", "sk-abcdefghijklmnop"]) {
    assert.ok(!json.includes(leaked), `leaked ${leaked}`);
  }
  // timestamps / prices must survive
  assert.equal(redactString("order 1765480000000 total 120.50"), "order 1765480000000 total 120.50");
});

test("state survives a round trip and rejects tampering when signed", () => {
  const w = createBugWitness({ app: { name: "t" }, sinks: [], secret: "s3cret" });
  const a = w.session();
  a.recordMessage("user", "hello");
  const state = a.exportState();
  const b = w.session({ state });
  assert.equal(b.id, a.id);
  assert.equal(b.events.length, 1);

  const tampered = state.replace(/^./, (c) => (c === "e" ? "f" : "e"));
  const c = w.session({ state: tampered });
  assert.notEqual(c.id, a.id);
  assert.equal(c.events.length, 0);
});

test("same bug gets the same fingerprint", async () => {
  const { sink, reports } = memorySink();
  const w = createBugWitness({ app: { name: "t" }, sinks: [sink] });
  for (const id of [101, 202]) {
    const s = w.session();
    await s.wrap("checkout", async () => { throw new TypeError(`order ${id}: cannot read 'price'`); })().catch(() => {});
    await s.report({ title: `Checkout broken ${id}`, trigger: "user_complaint", agentObservation: "x", userConsented: true });
  }
  assert.equal(reports[0]!.fingerprint, reports[1]!.fingerprint);
});
