export type Severity = "low" | "medium" | "high" | "critical";

/** Why the report was filed. */
export type Trigger = "user_complaint" | "agent_observation" | "manual";

export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
}

interface BaseEvent {
  /** ISO timestamp */
  at: string;
}

export interface MessageEvent extends BaseEvent {
  type: "message";
  role: "user" | "assistant" | "system";
  content: string;
}

export interface ToolCallEvent extends BaseEvent {
  type: "tool_call";
  tool: string;
  input: unknown;
  output?: unknown;
  error?: SerializedError;
  ok: boolean;
  durationMs: number;
  /** "agent" when an LLM called it, "app" when normal app code called it. */
  caller: "agent" | "app";
}

export interface ErrorEvent extends BaseEvent {
  type: "error";
  error: SerializedError;
  context?: Record<string, unknown>;
}

export interface LogEvent extends BaseEvent {
  type: "log";
  level: "info" | "warn" | "error";
  message: string;
  data?: unknown;
}

export type TraceEvent = MessageEvent | ToolCallEvent | ErrorEvent | LogEvent;

export type UserConsent = "not_asked" | "granted" | "declined";

/** What the agent (or developer) says when filing a report. */
export interface BugReportInput {
  title: string;
  trigger: Trigger;
  /** The user's own words, if they complained. */
  userDescription?: string;
  /** What the agent itself noticed. */
  agentObservation?: string;
  expectedBehavior?: string;
  actualBehavior?: string;
  severity?: Severity;
  /**
   * "not_asked": the agent decided this report needs no permission (e.g. an error it noticed itself).
   * "granted": the user agreed. "declined": the user said no, so nothing is filed.
   * Defaults to "not_asked". With `requireConsent: true`, only "granted" is filed.
   */
  userConsent?: UserConsent;
  /** Optional browser-side context the developer chooses to forward. */
  clientContext?: Record<string, unknown>;
  /** For bugs where nothing threw: the tool whose result looked wrong. Groups duplicate reports. */
  relatedTool?: string;
  /** Developer override: reports with the same fingerprint are treated as the same bug. */
  fingerprint?: string;
}

export interface ReportWriteup {
  title: string;
  summary: string;
  stepsToReproduce: string[];
  expectedBehavior: string;
  actualBehavior: string;
  suspectedCause: string;
  severity: Severity;
  labels: string[];
}

export interface BugReport {
  id: string;
  createdAt: string;
  fingerprint: string;
  app: AppInfo;
  sessionId: string;
  input: BugReportInput;
  writeup: ReportWriteup;
  evidence: {
    events: TraceEvent[];
    failedToolCalls: ToolCallEvent[];
    errors: ErrorEvent[];
    clientContext?: Record<string, unknown>;
    runtime: Record<string, string>;
  };
  /** URLs created by sinks that already ran (e.g. the GitHub issue), so later sinks can link to them. */
  links?: string[];
  /** Set once a verifier has re-run the bug in a sandbox. */
  verification?: Verification;
}

export interface AppInfo {
  name: string;
  version?: string;
  environment?: string;
  [key: string]: unknown;
}

export interface SinkResult {
  sink: string;
  ok: boolean;
  url?: string;
  id?: string | number;
  duplicate?: boolean;
  error?: string;
}

export interface Sink {
  name: string;
  send(report: BugReport): Promise<SinkResult>;
  /** Optional: add a follow-up note (e.g. a sandbox verification) to what `send` created. */
  annotate?(result: SinkResult, markdown: string): Promise<void>;
}

/** Outcome of re-running a reported bug in isolation. */
export interface Verification {
  status: "reproduced" | "not_reproduced" | "inconclusive";
  /** One line for humans, e.g. "TypeError: Cannot read properties of undefined (reading 'price')". */
  detail: string;
  /** Trimmed stdout/stderr of the run. */
  output?: string;
  durationMs: number;
  /** e.g. "sandcovery". */
  verifier: string;
}

/**
 * How to replay a bug in a sandbox: files to write and a command to run.
 * The command must print a final line: `BUGWITNESS_RESULT {"reproduced": boolean, "detail": string}`.
 */
export interface ReproRecipe {
  files: Record<string, string>;
  command: string;
}

/** Re-runs a report's failing step in isolation, so reports prove themselves. */
export interface Verifier {
  name: string;
  /** Return null when this report can't be replayed (nothing to verify). */
  verify(report: BugReport): Promise<Verification | null>;
}

/** Turns raw evidence into a developer-ready writeup (usually an LLM). */
export interface ReportWriter {
  write(args: {
    input: BugReportInput;
    events: TraceEvent[];
    app: AppInfo;
  }): Promise<ReportWriteup>;
}

export type ReportRefusal = "invalid" | "declined" | "consent_required" | "no_evidence" | "limit" | "sinks_failed";

export interface ReportResult {
  reported: boolean;
  /** Why nothing was filed (when `reported` is false). */
  code?: ReportRefusal;
  reportId?: string;
  fingerprint?: string;
  results: SinkResult[];
  /** True when this bug was already reported (in this session, or as an open issue). */
  duplicate?: boolean;
  /** Sandbox verification result, when it ran inside `report()` (not in `background`). */
  verification?: Verification;
  /** First successful URL (e.g. the GitHub issue). For developers; use `agentView()` for the agent. */
  url?: string;
  reason?: string;
}

/** What to hand back to the agent: no issue URLs, ids or sink errors, so nothing internal reaches the user. */
export interface AgentReportView {
  reported: boolean;
  alreadyKnown: boolean;
  note: string;
}
