import { randomUUID } from "node:crypto";
import type { BugReport, ReproRecipe, Verification, Verifier } from "../types";

export interface SandcoveryVerifierOptions {
  /** Sandcovery API key (`ak_…`). Keep it server-side. */
  apiKey: string;
  /** Sandbox size/provider, e.g. "sandcovery/2x4:cheapest". */
  slug?: string;
  /** The sandbox deletes itself after this many seconds even if cleanup fails. Default 120. */
  ttlSeconds?: number;
  /** Shell commands run before the recipe. Defaults to installing Node.js 22 (runs .ts files natively). */
  setup?: string;
  /** Builds the replay for a report, or null if this report can't be replayed. */
  recipe: (report: BugReport) => ReproRecipe | null;
  baseUrl?: string;
}

const NODE_SETUP =
  "command -v node >/dev/null || (cd /tmp && curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz | tar -xJ && ln -sf /tmp/node-v22.12.0-linux-x64/bin/node /usr/local/bin/node)";
const RESULT_MARKER = "BUGWITNESS_RESULT ";

/**
 * Verifies reports by replaying them in a throwaway Sandcovery sandbox (sandcovery.com):
 * create sandbox → setup → write the recipe's files → run → read BUGWITNESS_RESULT → delete.
 * Plain HTTPS calls, so it works from serverless functions.
 */
export function sandcoveryVerifier(opts: SandcoveryVerifierOptions): Verifier {
  const base = (opts.baseUrl ?? "https://www.sandcovery.com/api/v1").replace(/\/$/, "");
  const headers = { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json" };

  async function call(path: string, init: RequestInit = {}) {
    const res = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`Sandcovery ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
    return body;
  }
  const exec = async (id: string, command: string) =>
    (await call(`/sandboxes/${id}/exec`, { method: "POST", body: JSON.stringify({ command }) })) as {
      exit_code?: number;
      stdout?: string;
      stderr?: string;
    };

  return {
    name: "sandcovery",
    async verify(report) {
      const recipe = opts.recipe(report);
      if (!recipe) return null;
      const started = Date.now();
      const created = await call("/sandboxes", {
        method: "POST",
        headers: { "idempotency-key": `bugwitness-${report.id}-${randomUUID()}` },
        body: JSON.stringify({ slug: opts.slug ?? "sandcovery/2x4:cheapest", ttl_seconds: opts.ttlSeconds ?? 120 }),
      });
      const id = String(created.id ?? "");
      if (!id) throw new Error("Sandcovery returned no sandbox id");
      try {
        const setup = await exec(id, opts.setup ?? NODE_SETUP);
        if (setup.exit_code) return inconclusive(`Sandbox setup failed: ${tail(setup.stderr)}`, started);

        // Write files via base64 so any content survives the shell untouched.
        for (const [path, content] of Object.entries(recipe.files)) {
          const target = `/tmp/repro/${path.replace(/^\/+/, "")}`;
          const b64 = Buffer.from(content, "utf8").toString("base64");
          const w = await exec(id, `mkdir -p "$(dirname '${target}')" && echo '${b64}' | base64 -d > '${target}'`);
          if (w.exit_code) return inconclusive(`Could not write ${path}: ${tail(w.stderr)}`, started);
        }

        const run = await exec(id, `cd /tmp/repro && ${recipe.command}`);
        const output = tail(`${run.stdout ?? ""}${run.stderr ? `\n${run.stderr}` : ""}`, 1500);
        const line = (run.stdout ?? "").split("\n").reverse().find((l) => l.startsWith(RESULT_MARKER));
        if (!line) return inconclusive("The replay printed no BUGWITNESS_RESULT line", started, output);
        const parsed = JSON.parse(line.slice(RESULT_MARKER.length)) as { reproduced?: boolean; detail?: string };
        return {
          status: parsed.reproduced ? "reproduced" : "not_reproduced",
          detail: String(parsed.detail ?? ""),
          output,
          durationMs: Date.now() - started,
          verifier: "sandcovery",
        } satisfies Verification;
      } finally {
        await call(`/sandboxes/${id}`, { method: "DELETE" }).catch(() => {});
      }
    },
  };
}

function inconclusive(detail: string, started: number, output?: string): Verification {
  return { status: "inconclusive", detail, output, durationMs: Date.now() - started, verifier: "sandcovery" };
}

function tail(s: string | undefined, max = 300) {
  const t = (s ?? "").trim();
  return t.length > max ? `…${t.slice(-max)}` : t;
}
