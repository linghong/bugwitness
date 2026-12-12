import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBugWitness, sandcoveryVerifier, type Sink, type SinkResult } from "../src/index";

/** Fake Sandcovery API: records calls; the "run" command answers with a scripted result. */
async function fakeSandcovery(runStdout: string) {
  const calls: Array<{ method: string; url: string; body: any }> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      calls.push({ method: req.method!, url: req.url!, body });
      res.setHeader("content-type", "application/json");
      if (req.method === "POST" && req.url === "/api/v1/sandboxes") return res.end(JSON.stringify({ id: "sbx_1" }));
      if (req.method === "POST" && req.url === "/api/v1/sandboxes/sbx_1/exec") {
        const isRun = String(body.command).startsWith("cd /tmp/repro && ");
        return res.end(JSON.stringify({ exit_code: 0, stdout: isRun ? runStdout : "", stderr: "" }));
      }
      if (req.method === "DELETE") return res.end("{}");
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  return { baseUrl, calls, close: () => server.close() };
}

function annotatingSink() {
  const notes: string[] = [];
  let n = 0;
  const sink: Sink = {
    name: "github",
    send: async () => ({ sink: "github", ok: true, id: ++n, url: `https://github.com/o/r/issues/${n}` }),
    annotate: async (_r: SinkResult, md: string) => void notes.push(md),
  };
  return { sink, notes };
}

test("verifier replays a new bug in a sandbox and comments the result", async () => {
  const sc = await fakeSandcovery('setup ok\nBUGWITNESS_RESULT {"reproduced":true,"detail":"TypeError: price of undefined"}\n');
  try {
    const { sink, notes } = annotatingSink();
    const verifier = sandcoveryVerifier({
      apiKey: "ak_test",
      baseUrl: sc.baseUrl,
      recipe: () => ({ files: { "replay.mjs": "console.log('hi')" }, command: "node replay.mjs" }),
    });
    const s = createBugWitness({ app: { name: "t" }, sinks: [sink], verifier }).session();
    await s.wrap("checkout", async () => { throw new TypeError("boom"); })().catch(() => {});
    const r = await s.report({ title: "Checkout crashes", trigger: "agent_observation" });

    assert.equal(r.verification?.status, "reproduced");
    assert.match(notes[0]!, /Reproduced/);
    assert.match(notes[0]!, /price of undefined/);
    const urls = sc.calls.map((c) => `${c.method} ${c.url}`);
    assert.equal(urls[0], "POST /api/v1/sandboxes");
    assert.ok(sc.calls.some((c) => /base64 -d > '\/tmp\/repro\/replay.mjs'/.test(c.body?.command ?? "")), "file written");
    assert.equal(urls.at(-1), "DELETE /api/v1/sandboxes/sbx_1", "sandbox deleted");
  } finally {
    sc.close();
  }
});

test("repeats are not re-verified, and background() defers the work", async () => {
  const sc = await fakeSandcovery('BUGWITNESS_RESULT {"reproduced":false,"detail":"total is correct"}');
  try {
    const { sink, notes } = annotatingSink();
    const deferred: Array<() => Promise<void>> = [];
    const verifier = sandcoveryVerifier({ apiKey: "k", baseUrl: sc.baseUrl, recipe: () => ({ files: {}, command: "true" }) });
    const s = createBugWitness({ app: { name: "t" }, sinks: [sink], verifier, background: (t) => void deferred.push(t) }).session();
    await s.wrap("applyCoupon", async () => ({ total: 999 }))();
    const first = await s.report({ title: "Coupon raises total", trigger: "agent_observation", relatedTool: "applyCoupon" });
    assert.equal(first.verification, undefined, "deferred, not awaited");
    assert.equal(deferred.length, 1);
    await deferred[0]!();
    assert.match(notes[0]!, /Could not reproduce/);

    await s.report({ title: "Coupon again", trigger: "agent_observation", relatedTool: "applyCoupon" });
    assert.equal(deferred.length, 1, "duplicate in session is not verified again");
  } finally {
    sc.close();
  }
});

test("a broken verifier never breaks reporting", async () => {
  const { sink, notes } = annotatingSink();
  const verifier = { name: "x", verify: async () => { throw new Error("sandbox down"); } };
  const s = createBugWitness({ app: { name: "t" }, sinks: [sink], verifier }).session();
  await s.wrap("checkout", async () => { throw new Error("boom"); })().catch(() => {});
  const r = await s.report({ title: "Checkout", trigger: "agent_observation" });
  assert.equal(r.reported, true);
  assert.equal(r.verification?.status, "inconclusive");
  assert.match(notes[0]!, /sandbox down/);
});
