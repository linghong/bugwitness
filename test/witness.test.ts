import assert from "node:assert/strict";
import { test } from "node:test";
import { agentView, createBugWitness, redactString, renderMarkdown, type BugReport, type Sink } from "../src/index";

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

test("requireConsent: only granted reports are sent, with evidence", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink], requireConsent: true }).session();
  s.recordMessage("user", "checkout is broken!!");
  await s.wrap("checkout", async () => { throw new Error("payment failed"); })().catch(() => {});

  const denied = await s.report({ title: "Checkout fails", trigger: "user_complaint", agentObservation: "500" });
  assert.equal(denied.reported, false);
  assert.match(denied.reason!, /consent/i);

  const ok = await s.report({ title: "Checkout fails", trigger: "user_complaint", agentObservation: "500", userConsent: "granted" });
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
  await s.report({ title: "x", trigger: "manual", agentObservation: "y", userConsent: "granted" });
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
    await s.report({ title: `Checkout broken ${id}`, trigger: "user_complaint", agentObservation: "x", userConsent: "granted" });
  }
  assert.equal(reports[0]!.fingerprint, reports[1]!.fingerprint);
});

test("the same bug is only sent once per session", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  await s.wrap("checkout", async () => { throw new TypeError("price is undefined"); })().catch(() => {});
  const first = await s.report({ title: "Checkout crashes", trigger: "agent_observation", userConsent: "granted" });
  const again = await s.report({ title: "Checkout broken again", trigger: "user_complaint", userConsent: "granted" });
  assert.equal(first.reported, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.url, first.url);
  assert.equal(reports.length, 1);
});

test("silent bugs group by relatedTool, not by the wording of the title", async () => {
  const fps: string[] = [];
  for (const title of ["Coupon raises total", "Discount added instead of subtracted"]) {
    const { sink } = memorySink();
    const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
    const r = await s.report({ title, trigger: "user_complaint", relatedTool: "applyCoupon", userConsent: "granted" });
    fps.push(r.fingerprint!);
  }
  assert.equal(fps[0], fps[1]);
});

test("redacts OS usernames in stack-trace paths", () => {
  assert.equal(redactString("at f (/Users/alice/app/x.js:1:2)"), "at f (/Users/[user]/app/x.js:1:2)");
  assert.equal(redactString("/home/bob/srv/y.js"), "/home/[user]/srv/y.js");
});

test("by default the agent decides: not_asked is filed, declined is not", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  await s.wrap("checkout", async () => { throw new TypeError("boom"); })().catch(() => {});
  const silent = await s.report({ title: "Checkout crashes", trigger: "agent_observation", userConsent: "not_asked" });
  assert.equal(silent.reported, true);
  const declined = await s.report({ title: "Coupon wrong", trigger: "user_complaint", relatedTool: "applyCoupon", userConsent: "declined" });
  assert.equal(declined.reported, false);
  assert.equal(reports.length, 1);
});

test("agentView hides issue URLs and internals", async () => {
  const { sink } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  const r = await s.report({ title: "x", trigger: "agent_observation", relatedTool: "applyCoupon" });
  const view = agentView(r);
  assert.deepEqual(view, { reported: true, alreadyKnown: false, note: "The team has been notified." });
  assert.ok(!JSON.stringify(view).includes("example.test"));
});

test("agent observations without any evidence are rejected", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  await s.wrap("viewCart", async () => ({ total: 249 }))();
  const r = await s.report({ title: "Cart total looks weird", trigger: "agent_observation" });
  assert.equal(r.reported, false);
  assert.match(r.reason!, /No evidence/);
  assert.equal(reports.length, 0);
});

test("agent consent is verified: ask, wait for the user's reply, then file", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  const tool = s.reportBugTool();
  const complaint = { title: "Coupon raises total", trigger: "user_complaint", relatedTool: "applyCoupon" };
  s.recordMessage("user", "the coupon made it more expensive!");

  // A complaint filed without asking is turned into a consent request
  const r1 = await tool.execute({ ...complaint, userConsent: "not_asked" });
  assert.equal(r1.code, "consent_required");
  assert.match(agentView(r1).note, /ask the user/);
  // Same turn: neither invented consent nor a silent re-file gets through
  assert.equal((await tool.execute({ ...complaint, userConsent: "granted" })).code, "consent_required");
  assert.equal((await tool.execute({ ...complaint, trigger: "agent_observation", userConsent: "not_asked" })).code, "consent_required");
  assert.equal(reports.length, 0);

  // The user answers on the next turn
  s.recordMessage("assistant", "May I send this to our team?");
  s.recordMessage("user", "yes");
  const r2 = await tool.execute({ ...complaint, userConsent: "granted" });
  assert.equal(r2.reported, true);
  assert.equal(reports.length, 1);
});

test("agent cannot claim consent it never asked for; declined is respected", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  const tool = s.reportBugTool();
  s.recordMessage("user", "checkout is broken");
  assert.equal((await tool.execute({ title: "x", trigger: "user_complaint", userConsent: "granted" })).code, "consent_required");
  s.recordMessage("user", "no thanks");
  const r = await tool.execute({ title: "x", trigger: "user_complaint", userConsent: "declined" });
  assert.equal(r.code, "declined");
  assert.equal(reports.length, 0);
});

test("agent observations are filed without asking", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  await s.wrap("checkout", async () => { throw new TypeError("boom"); })().catch(() => {});
  const r = await s.reportBugTool().execute({ title: "Checkout crashes", trigger: "agent_observation", userConsent: "not_asked" });
  assert.equal(r.reported, true);
  assert.equal(reports.length, 1);
});

test("reports filed without consent contain no chat text", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  s.recordMessage("user", "my name is Dana and checkout broke");
  await s.wrap("checkout", async () => { throw new TypeError("boom"); })().catch(() => {});
  await s.reportBugTool().execute({ title: "Checkout crashes", trigger: "agent_observation", userConsent: "not_asked", userDescription: "Dana says it broke" });
  const md = renderMarkdown(reports[0]!);
  assert.ok(!md.includes("Dana"));
  assert.match(md, /boom/);
});

test("consent counts when the agent asked in its previous reply (no tool call needed first)", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  const tool = s.reportBugTool();
  s.recordMessage("user", "why do the socks have no price? broken!");
  s.recordMessage("assistant", "That looks like a problem on our side. May I send this to our team so they can fix it?");
  s.recordMessage("user", "yes please");
  const r = await tool.execute({ title: "Socks have no price", trigger: "user_complaint", relatedTool: "search", userConsent: "granted" });
  assert.equal(r.reported, true);
  assert.equal(reports.length, 1);
});

test("an unrelated earlier question is not consent", async () => {
  const { sink, reports } = memorySink();
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink] }).session();
  s.recordMessage("assistant", "Hi! What are you shopping for today?");
  s.recordMessage("user", "checkout is broken");
  const r = await s.reportBugTool().execute({ title: "x", trigger: "user_complaint", userConsent: "granted" });
  assert.equal(r.code, "consent_required");
  assert.equal(reports.length, 0);
});
