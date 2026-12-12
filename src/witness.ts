import { createHash, randomUUID } from "node:crypto";
import { renderVerification } from "./markdown";
import { redact, truncate } from "./redact";
import { decodeState, encodeState } from "./state";
import { reportBugToolDefinition, type ToolDefinition } from "./tool";
import type {
  AgentReportView,
  AppInfo,
  BugReport,
  BugReportInput,
  ErrorEvent,
  LogEvent,
  MessageEvent,
  ReportResult,
  ReportWriter,
  SerializedError,
  Sink,
  SinkResult,
  ToolCallEvent,
  Verification,
  Verifier,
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
  /**
   * By default the agent decides whether to ask the user (see `userConsent`); a "declined"
   * report is never filed. Set true to only file reports the user explicitly granted.
   */
  requireConsent?: boolean;
  /** Max reports a single session may file. Default 5. */
  maxReportsPerSession?: number;
  /** Extra redaction applied after the built-in rules. */
  redact?: (value: unknown) => unknown;
  /**
   * Re-run each newly filed bug in a sandbox and attach the result (e.g. a GitHub comment
   * "✅ Reproduced"). Repeats of an already-filed bug are not re-verified.
   */
  verifier?: Verifier;
  /**
   * Runs slow follow-up work (verification) after your response is sent. On Vercel/Next.js pass
   * `(task) => after(task)`; elsewhere omit it and the work is awaited inside `report()`.
   */
  background?: (task: () => Promise<void>) => void;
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
  const requireConsent = config.requireConsent ?? false;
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

    const lastIndex = (pred: (e: TraceEvent) => boolean) => {
      for (let i = events.length - 1; i >= 0; i--) if (pred(events[i]!)) return i;
      return -1;
    };
    const lastIndexBefore = (end: number, pred: (e: TraceEvent) => boolean) => {
      for (let i = end - 1; i >= 0; i--) if (pred(events[i]!)) return i;
      return -1;
    };
    const isLog = (msg: string) => (e: TraceEvent) => e.type === "log" && e.message === msg;
    const askUser = (reason: string): ReportResult => {
      push({ type: "log", at: now(), level: "info", message: "bugwitness:consent_requested" });
      return { reported: false, code: "consent_required", results: [], reason };
    };

    /**
     * `fromAgent`: consent claimed by the agent is verified. "granted"/"declined" only count after
     * BugWitness asked for consent AND a new user message arrived, so an agent can't invent consent.
     * Consent passed by your own code (e.g. a feedback form) is trusted.
     */
    async function fileReport(rawInput: BugReportInput, fromAgent: boolean): Promise<ReportResult> {
      const input = clean(rawInput);
      if (!input?.title || !input.trigger) return { reported: false, code: "invalid", results: [], reason: "title and trigger are required" };
      const consent = input.userConsent ?? "not_asked";

      if (fromAgent) {
        const requested = lastIndex(isLog("bugwitness:consent_requested"));
        const resolved = lastIndex(isLog("bugwitness:consent_resolved"));
        const pending = requested > resolved;
        const lastUser = lastIndex((e) => e.type === "message" && e.role === "user");
        // The user answered a question: either BugWitness asked for consent earlier, or the agent's
        // previous reply asked the user something (agents usually ask in text before calling).
        const prevAssistant = lastUser < 0 ? -1 : lastIndexBefore(lastUser, (e) => e.type === "message" && e.role === "assistant");
        const agentAsked = prevAssistant >= 0 && asksPermission((events[prevAssistant] as MessageEvent).content);
        const answered = (pending && lastUser > requested) || agentAsked;
        if (pending && lastUser <= requested) {
          return { reported: false, code: "consent_required", results: [], reason: "Waiting for the user's answer. Ask them, and end your turn." };
        }
        if (consent !== "not_asked" && !answered) {
          return askUser("You have not asked the user yet. Ask them if you may send this report, end your turn, then call again with their answer.");
        }
        if (consent === "not_asked" && (requireConsent || input.trigger === "user_complaint")) {
          return askUser("User complaints need the user's permission. Ask them if you may send this report, end your turn, then call again with their answer.");
        }
        if (answered) push({ type: "log", at: now(), level: "info", message: "bugwitness:consent_resolved", data: { consent } });
      } else if (requireConsent && consent !== "granted") {
        return { reported: false, code: "consent_required", results: [], reason: "User consent is required." };
      }
      if (consent === "declined") {
        return { reported: false, code: "declined", results: [], reason: "The user declined, so no report was filed." };
      }
      return send(input);
    }

    async function send(rawInput: BugReportInput): Promise<ReportResult> {
      const filedLogs = events.filter(
        (e): e is LogEvent => e.type === "log" && e.message === "bugwitness:report_filed",
      );
      // Without the user's permission, the report carries technical evidence only: no chat text.
      const withUserContent = rawInput.userConsent === "granted";
      const input: BugReportInput = withUserContent ? rawInput : { ...rawInput, userDescription: undefined };
      const snapshot: TraceEvent[] = withUserContent
        ? events.slice()
        : events.map((e) => (e.type === "message" ? { ...e, content: "[chat message not included: no user consent]" } : e));
      const failedToolCalls = snapshot.filter((e): e is ToolCallEvent => e.type === "tool_call" && !e.ok);
      const errors = snapshot.filter((e): e is ErrorEvent => e.type === "error");
      if (input.trigger === "agent_observation" && !failedToolCalls.length && !errors.length && !input.relatedTool) {
        return {
          reported: false,
          code: "no_evidence",
          results: [],
          reason: "No evidence: an agent_observation needs a failed tool call, a recorded error, or relatedTool (the tool whose result looked wrong).",
        };
      }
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
      if (filedLogs.length >= maxReports) return { reported: false, code: "limit", results: [], reason: "Report limit reached for this session." };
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
          runtime: { node: process.version, platform: process.platform, sdk: "bugwitness@0.3.1" },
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
      // Verify only brand-new bugs, so repeats don't spin up sandboxes or add more comments.
      let verification: Verification | undefined;
      const isNew = results.some((r) => r.ok && !r.duplicate);
      if (config.verifier && ok && isNew) {
        const task = async () => {
          verification = (await runVerification(config.verifier!, config.sinks, report, results)) ?? undefined;
        };
        if (config.background) config.background(task);
        else await task();
      }
      if (ok) push({ type: "log", at: now(), level: "info", message: "bugwitness:report_filed", data: { reportId: report.id, fingerprint: fp, links: report.links } });
      return {
        reported: ok,
        reportId: report.id,
        fingerprint: report.fingerprint,
        results,
        duplicate: results.some((r) => r.duplicate),
        verification,
        url: report.links![0],
        code: ok ? undefined : "sinks_failed",
        reason: ok ? undefined : "All sinks failed: " + results.map((r) => `${r.sink}: ${r.error}`).join("; "),
      };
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
          execute: (args: unknown) => fileReport(args as BugReportInput, true),
        };
      },
      report: (input) => fileReport(input, false),
      exportState() {
        return encodeState({ sessionId: id, events }, config.secret);
      },
    };
    return self;
  }

  return { session, config };
}

/** Did this assistant message ask the user for permission to send/report something? */
function asksPermission(text: string): boolean {
  return text.includes("?") && /\b(send|report|share|pass|forward|submit|notify|team|developers?)\b/i.test(text);
}

/** Runs the verifier and lets each sink that supports it attach the outcome. Never throws. */
async function runVerification(verifier: Verifier, sinks: Sink[], report: BugReport, results: SinkResult[]): Promise<Verification | null> {
  let v: Verification | null;
  try {
    v = await verifier.verify(report);
  } catch (err) {
    v = { status: "inconclusive", detail: `Verifier failed: ${(err as Error).message}`, durationMs: 0, verifier: verifier.name };
  }
  if (!v) return null;
  report.verification = v;
  const note = renderVerification(v);
  // Sinks are matched by name to the results they produced.
  await Promise.all(
    results.filter((r) => r.ok && !r.duplicate).map(async (r) => {
      const sink = sinks.find((s) => s.name === r.sink);
      await sink?.annotate?.(r, note).catch(() => {});
    }),
  );
  return v;
}

/** Convert a ReportResult into what the agent should see: no URLs or internals. */
export function agentView(r: ReportResult): AgentReportView {
  if (!r.reported) {
    const notes: Record<string, string> = {
      declined: "Not filed: the user declined.",
      consent_required: "Not filed yet: ask the user for permission first, then call report_bug again with userConsent 'granted' or 'declined'.",
      no_evidence: "Not filed: no evidence of a bug (no failed tool call and no relatedTool). If the data looks fine, explain it to the user.",
      limit: "Not filed: report limit reached for this conversation.",
    };
    return { reported: false, alreadyKnown: false, note: notes[r.code ?? ""] ?? "Not filed." };
  }
  return r.duplicate
    ? { reported: true, alreadyKnown: true, note: "The team already knows about this problem." }
    : { reported: true, alreadyKnown: false, note: "The team has been notified." };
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
