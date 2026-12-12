import { randomUUID } from "node:crypto";
import type { BugReport, SerializedError, Sink, SinkResult, TraceEvent } from "../types";

export interface SentrySinkOptions {
  /** Project DSN from Sentry → Project Settings → Client Keys. It can only send events, not read them. */
  dsn: string;
  /** Override the environment shown in Sentry (defaults to `app.environment`). */
  environment?: string;
  /** Max trace events sent as breadcrumbs. Default 40. */
  maxBreadcrumbs?: number;
}

interface ParsedDsn {
  envelopeUrl: string;
  publicKey: string;
}

export function parseDsn(dsn: string): ParsedDsn {
  const u = new URL(dsn);
  const publicKey = decodeURIComponent(u.username);
  const parts = u.pathname.split("/").filter(Boolean);
  const projectId = parts.pop();
  if (!publicKey || !projectId) throw new Error("Invalid Sentry DSN");
  const prefix = parts.length ? `/${parts.join("/")}` : "";
  return { envelopeUrl: `${u.protocol}//${u.host}${prefix}/api/${projectId}/envelope/`, publicKey };
}

const LEVEL = { low: "info", medium: "warning", high: "error", critical: "fatal" } as const;

/**
 * Sends each report to Sentry as an event, without the Sentry SDK.
 *
 * - Crashes arrive as exceptions with a stack trace; bugs that never threw (a wrong total)
 *   arrive as message events — the kind of bug Sentry would otherwise never see.
 * - Grouped by the BugWitness fingerprint, so repeats of a bug land in one Sentry issue.
 * - The trace becomes breadcrumbs; the write-up and any GitHub issue link are attached.
 */
export function sentrySink(opts: SentrySinkOptions): Sink {
  const { envelopeUrl, publicKey } = parseDsn(opts.dsn);
  const maxCrumbs = opts.maxBreadcrumbs ?? 40;

  return {
    name: "sentry",
    async send(report: BugReport): Promise<SinkResult> {
      try {
        const eventId = randomUUID().replace(/-/g, "");
        const w = report.writeup;
        const crash = report.evidence.failedToolCalls.at(-1)?.error ?? report.evidence.errors.at(-1)?.error;
        const githubIssue = report.links?.find((l) => l.includes("github.com"));

        const event: Record<string, unknown> = {
          event_id: eventId,
          timestamp: Date.parse(report.createdAt) / 1000,
          platform: "node",
          level: LEVEL[w.severity] ?? "error",
          logger: "bugwitness",
          release: report.app.version ? `${report.app.name}@${report.app.version}` : undefined,
          environment: opts.environment ?? report.app.environment,
          message: { formatted: `[BugWitness] ${w.title}` },
          fingerprint: ["bugwitness", report.fingerprint],
          tags: {
            "bugwitness.trigger": report.input.trigger,
            "bugwitness.consent": report.input.userConsent ?? "not_asked",
            "bugwitness.crash": crash ? "yes" : "no (silent bug)",
            ...(report.input.relatedTool ? { "bugwitness.tool": report.input.relatedTool } : {}),
          },
          contexts: {
            bugwitness: {
              summary: w.summary,
              "steps to reproduce": w.stepsToReproduce.map((s, i) => `${i + 1}. ${s}`).join("\n"),
              expected: w.expectedBehavior,
              actual: w.actualBehavior,
              "suspected cause": w.suspectedCause,
              "agent observation": report.input.agentObservation,
              "user said": report.input.userDescription,
              "github issue": githubIssue,
              "report id": report.id,
              "session id": report.sessionId,
            },
          },
          breadcrumbs: { values: report.evidence.events.slice(-maxCrumbs).map(breadcrumb) },
        };
        if (crash) event.exception = { values: [exception(crash)] };

        const envelope = [
          JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }),
          JSON.stringify({ type: "event" }),
          JSON.stringify(event),
        ].join("\n");

        const res = await fetch(envelopeUrl, {
          method: "POST",
          headers: {
            "content-type": "application/x-sentry-envelope",
            "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${publicKey}, sentry_client=bugwitness/0.3.0`,
          },
          body: envelope,
        });
        if (!res.ok) throw new Error(`Sentry ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return { sink: "sentry", ok: true, id: eventId };
      } catch (err) {
        return { sink: "sentry", ok: false, error: (err as Error).message };
      }
    },
  };
}

function exception(err: SerializedError) {
  const frames = parseStack(err.stack);
  return { type: err.name, value: err.message, ...(frames.length ? { stacktrace: { frames } } : {}) };
}

/** V8 "at fn (file:line:col)" lines → Sentry frames (oldest first, as Sentry expects). */
function parseStack(stack?: string) {
  if (!stack) return [];
  const frames: Array<Record<string, unknown>> = [];
  for (const line of stack.split("\n")) {
    const m = line.match(/^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/);
    if (!m) continue;
    const file = m[2]!;
    frames.push({
      function: m[1] ?? "<anonymous>",
      filename: file,
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !file.includes("node_modules") && !file.startsWith("node:"),
    });
  }
  return frames.reverse();
}

function breadcrumb(e: TraceEvent) {
  const timestamp = Date.parse(e.at) / 1000;
  switch (e.type) {
    case "tool_call":
      return {
        timestamp,
        category: `tool.${e.caller}`,
        level: e.ok ? "info" : "error",
        message: `${e.tool}${e.ok ? "" : ` failed: ${e.error?.message ?? "error"}`}`,
        data: { input: e.input, output: e.output, durationMs: e.durationMs },
      };
    case "message":
      return { timestamp, category: `chat.${e.role}`, level: "info", message: e.content };
    case "error":
      return { timestamp, category: "error", level: "error", message: `${e.error.name}: ${e.error.message}` };
    default:
      return { timestamp, category: "log", level: e.level === "warn" ? "warning" : e.level, message: e.message, data: e.data };
  }
}
