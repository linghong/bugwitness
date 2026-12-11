import { createHash, randomUUID } from "node:crypto";
import { redact, truncate } from "./redact";
import { decodeState, encodeState } from "./state";
import { reportBugToolDefinition, type ToolDefinition } from "./tool";
import type {
  AppInfo,
  BugReport,
  BugReportInput,
  ErrorEvent,
  LogEvent,
  ReportResult,
  ReportWriter,
  SerializedError,
  Sink,
  SinkResult,
  ToolCallEvent,
  TraceEvent,
} from "./types";
import { templateWriter } from "./writers/template";

export interface BugWitnessConfig {
  app: AppInfo;
  sinks: Sink[];
  /** Writes the developer-facing report. Defaults to a no-LLM template. */
  writer?: ReportWriter;
  /** Signs exported session state so clients can't forge evidence. Strongly recommended. */
  secret?: string;
  /** Max events kept per session (oldest dropped first). Default 60. */
  maxEvents?: number;
  /** Require `userConsented: true` before anything is sent. Default true. */
  requireConsent?: boolean;
  /** Max reports a single session may file. Default 5. */
  maxReportsPerSession?: number;
  /** Extra redaction applied after the built-in rules. */
  redact?: (value: unknown) => unknown;
}

export interface SessionOptions {
  /** Restore a session from `session.exportState()` (e.g. from the previous request). */
  state?: string | null;
  sessionId?: string;
}

type AnyFn = (...args: any[]) => any;

export interface BugWitness {
  session(opts?: SessionOptions): WitnessSession;
  config: Readonly<BugWitnessConfig>;
}

export interface WitnessSession {
  readonly id: string;
  readonly events: readonly TraceEvent[];
  recordMessage(role: "user" | "assistant" | "system", content: string): void;
  recordError(error: unknown, context?: Record<string, unknown>): void;
  log(level: "info" | "warn" | "error", message: string, data?: unknown): void;
  /** Wraps one function so every call (input, output, thrown error, timing) is recorded. */
  wrap<F extends AnyFn>(name: string, fn: F, caller?: "agent" | "app"): F;
  /** Wraps a map of agent tools. Errors are recorded and re-thrown unchanged. */
  wrapTools<T extends Record<string, AnyFn>>(tools: T, caller?: "agent" | "app"): T;
  /** The `report_bug` tool to give your agent: a JSON-schema definition plus its executor. */
  reportBugTool(): { definition: ToolDefinition; execute: (args: unknown) => Promise<ReportResult> };
  /** File a report directly (from an agent tool, a feedback button, an error boundary...). */
  report(input: BugReportInput): Promise<ReportResult>;
  /** Serialize the trace (signed if `secret` is set) to carry it across stateless requests. */
  exportState(): string;
}

export function createBugWitness(config: BugWitnessConfig): BugWitness {
  const maxEvents = config.maxEvents ?? 60;
  const writer = config.writer ?? templateWriter();
  const requireConsent = config.requireConsent ?? true;
  const maxReports = config.maxReportsPerSession ?? 5;
  const clean = <T>(v: T): T => {
    const r = redact(truncate(v));
    return (config.redact ? config.redact(r) : r) as T;
  };

  function session(opts: SessionOptions = {}): WitnessSession {
    const restored = opts.state ? decodeState(opts.state, config.secret) : null;
    const id = restored?.sessionId ?? opts.sessionId ?? randomUUID();
    const events: TraceEvent[] = restored?.events ?? [];

    const push = (e: TraceEvent) => {
      events.push(clean(e));
      if (events.length > maxEvents) events.splice(0, events.length - maxEvents);
    };
    const now = () => new Date().toISOString();

    function wrap<F extends AnyFn>(name: string, fn: F, caller: "agent" | "app" = "agent"): F {
      return (async (...args: unknown[]) => {
        const started = Date.now();
        const input = args.length <= 1 ? args[0] : args;
        try {
          const output = await fn(...args);
          const looksFailed = !!output && typeof output === "object" && "error" in (output as object) && (output as { error: unknown }).error;
          push({ type: "tool_call", at: now(), tool: name, input, output, ok: !looksFailed, durationMs: Date.now() - started, caller });
          return output;
        } catch (err) {
          push({ type: "tool_call", at: now(), tool: name, input, error: serializeError(err), ok: false, durationMs: Date.now() - started, caller });
          throw err;
        }
      }) as unknown as F;
    }

    const self: WitnessSession = {
      id,
      get events() {
        return events;
      },
      recordMessage(role, content) {
        push({ type: "message", at: now(), role, content });
      },
      recordError(error, context) {
        push({ type: "error", at: now(), error: serializeError(error), context });
      },
      log(level, message, data) {
        push({ type: "log", at: now(), level, message, data });
      },
      wrap,
      wrapTools(tools, caller = "agent") {
        const out: Record<string, AnyFn> = {};
        for (const [name, fn] of Object.entries(tools)) out[name] = wrap(name, fn, caller);
        return out as typeof tools;
      },
      reportBugTool() {
        return {
          definition: reportBugToolDefinition,
          execute: (args: unknown) => self.report(args as BugReportInput),
        };
      },
      async report(rawInput) {
        const input = clean(rawInput);
        if (!input?.title || !input.trigger) return { reported: false, results: [], reason: "title and trigger are required" };
        if (requireConsent && input.userConsented !== true) {
          return { reported: false, results: [], reason: "User consent is required. Ask the user if you may send a bug report, then call again with userConsented: true." };
        }
        const filedLogs = events.filter(
          (e): e is LogEvent => e.type === "log" && e.message === "bugwitness:report_filed",
        );
        const snapshot = events.slice();
        const failedToolCalls = snapshot.filter((e): e is ToolCallEvent => e.type === "tool_call" && !e.ok);
        const errors = snapshot.filter((e): e is ErrorEvent => e.type === "error");
        const fp = input.fingerprint ?? fingerprint(input, failedToolCalls, errors);

        // Same bug already filed in this session: don't send it again.
        const prior = filedLogs.find((e) => (e.data as { fingerprint?: string } | undefined)?.fingerprint === fp);
        if (prior) {
          const d = prior.data as { reportId?: string; links?: string[] };
          return {
            reported: true,
            duplicate: true,
            reportId: d.reportId,
            fingerprint: fp,
            results: [],
            url: d.links?.[0],
            reason: "Already reported in this session.",
          };
        }
        if (filedLogs.length >= maxReports) return { reported: false, results: [], reason: "Report limit reached for this session." };
        const writeup = await writer.write({ input, events: snapshot, app: config.app });

        const report: BugReport = {
          id: `bw_${randomUUID().slice(0, 8)}`,
          createdAt: now(),
          fingerprint: fp,
          app: config.app,
          sessionId: id,
          input,
          writeup,
          evidence: {
            events: snapshot,
            failedToolCalls,
            errors,
            clientContext: input.clientContext,
            runtime: { node: process.version, platform: process.platform, sdk: "bugwitness@0.1.0" },
          },
          links: [],
        };

        // Sequential so later sinks (e.g. Slack) can link to earlier ones (e.g. the GitHub issue).
        const results: SinkResult[] = [];
        for (const sink of config.sinks) {
          const r: SinkResult = await sink.send(report).catch((err: Error) => ({ sink: sink.name, ok: false, error: err.message }));
          results.push(r);
          if (r.ok && r.url) report.links!.push(r.url);
        }
        const ok = results.some((r) => r.ok);
        if (ok) push({ type: "log", at: now(), level: "info", message: "bugwitness:report_filed", data: { reportId: report.id, fingerprint: fp, links: report.links } });
        return {
          reported: ok,
          reportId: report.id,
          fingerprint: report.fingerprint,
          results,
          duplicate: results.some((r) => r.duplicate),
          url: report.links![0],
          reason: ok ? undefined : "All sinks failed: " + results.map((r) => `${r.sink}: ${r.error}`).join("; "),
        };
      },
      exportState() {
        return encodeState({ sessionId: id, events }, config.secret);
      },
    };
    return self;
  }

  return { session, config };
}

export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack };
  return { name: "NonError", message: typeof err === "string" ? err : JSON.stringify(err) };
}

/**
 * Groups reports of the same underlying bug: the first stack frame / tool + error
 * message with numbers and ids stripped; for silent bugs the tool the agent named;
 * otherwise the title.
 */
function fingerprint(input: BugReportInput, failed: ToolCallEvent[], errors: ErrorEvent[]): string {
  const norm = (s: string) => s.toLowerCase().replace(/[0-9a-f]{8,}|\d+/g, "#").replace(/\s+/g, " ").trim();
  const f = failed[failed.length - 1];
  const e = errors[errors.length - 1];
  const basis = f
    ? `tool:${f.tool}:${norm(f.error?.message ?? JSON.stringify(f.output ?? ""))}`
    : e
      ? `error:${norm(e.error.message)}`
      : input.relatedTool
        ? `silent:${norm(input.relatedTool)}`
        : `title:${norm(input.title)}`;
  return createHash("sha256").update(basis).digest("hex").slice(0, 12);
}
