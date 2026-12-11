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
  /** Must be true unless consent is disabled in config. */
  userConsented?: boolean;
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
}

/** Turns raw evidence into a developer-ready writeup (usually an LLM). */
export interface ReportWriter {
  write(args: {
    input: BugReportInput;
    events: TraceEvent[];
    app: AppInfo;
  }): Promise<ReportWriteup>;
}

export interface ReportResult {
  reported: boolean;
  reportId?: string;
  fingerprint?: string;
  results: SinkResult[];
  /** True when this bug was already reported (in this session, or as an open issue). */
  duplicate?: boolean;
  /** First successful URL (e.g. the GitHub issue), handy for telling the user. */
  url?: string;
  reason?: string;
}
