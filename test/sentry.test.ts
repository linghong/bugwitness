import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBugWitness, sentrySink, type Sink } from "../src/index";
import { parseDsn } from "../src/sinks/sentry";

/** Minimal fake Sentry ingest endpoint that records envelopes. */
async function fakeSentry() {
  const received: Array<{ url: string; auth: string; lines: unknown[] }> = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ url: req.url!, auth: String(req.headers["x-sentry-auth"]), lines: body.split("\n").map((l) => JSON.parse(l)) });
      res.writeHead(200, { "content-type": "application/json" }).end('{"id":"x"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  return { dsn: `http://pubkey123@127.0.0.1:${port}/42`, received, close: () => server.close() };
}

const githubLike: Sink = { name: "github", send: async () => ({ sink: "github", ok: true, url: "https://github.com/o/r/issues/7" }) };

test("parseDsn builds the envelope URL", () => {
  assert.deepEqual(parseDsn("https://abc@o1.ingest.sentry.io/789"), {
    envelopeUrl: "https://o1.ingest.sentry.io/api/789/envelope/",
    publicKey: "abc",
  });
});

test("crash → Sentry exception with stack, grouped by fingerprint, linked to GitHub", async () => {
  const sentry = await fakeSentry();
  try {
    const s = createBugWitness({ app: { name: "shop", version: "1.0", environment: "test" }, sinks: [githubLike, sentrySink({ dsn: sentry.dsn })] }).session();
    await s.wrap("checkout", async () => { throw new TypeError("Cannot read properties of undefined (reading 'price')"); })().catch(() => {});
    const r = await s.report({ title: "Checkout crashes", trigger: "agent_observation" });
    assert.equal(r.results.find((x) => x.sink === "sentry")?.ok, true);

    const { url, auth, lines } = sentry.received[0]!;
    assert.equal(url, "/api/42/envelope/");
    assert.match(auth, /sentry_key=pubkey123/);
    const event = lines[2] as any;
    assert.equal(event.exception.values[0].type, "TypeError");
    assert.ok(event.exception.values[0].stacktrace.frames.length > 0);
    assert.deepEqual(event.fingerprint, ["bugwitness", r.fingerprint]);
    assert.equal(event.contexts.bugwitness["github issue"], "https://github.com/o/r/issues/7");
    assert.equal(event.tags["bugwitness.crash"], "yes");
    assert.ok(event.breadcrumbs.values.some((b: any) => b.category === "tool.agent" && b.level === "error"));
  } finally {
    sentry.close();
  }
});

test("silent bug → message event with no exception", async () => {
  const sentry = await fakeSentry();
  try {
    const s = createBugWitness({ app: { name: "shop" }, sinks: [sentrySink({ dsn: sentry.dsn })] }).session();
    await s.wrap("applyCoupon", async () => ({ subtotal: 249, total: 273.9 }))();
    await s.report({ title: "Coupon raises total", trigger: "agent_observation", relatedTool: "applyCoupon" });
    const event = sentry.received[0]!.lines[2] as any;
    assert.equal(event.exception, undefined);
    assert.equal(event.message.formatted, "[BugWitness] Coupon raises total");
    assert.equal(event.tags["bugwitness.crash"], "no (silent bug)");
    assert.equal(event.tags["bugwitness.tool"], "applyCoupon");
  } finally {
    sentry.close();
  }
});
