import type { ReportWriter, ReportWriteup, Severity, ToolCallEvent, TraceEvent } from "../types";

/** No-LLM fallback: builds a writeup straight from the evidence. */
export function templateWriter(): ReportWriter {
  return {
    async write({ input, events }) {
      return buildTemplateWriteup(input, events);
    },
  };
}

export function buildTemplateWriteup(
  input: Parameters<ReportWriter["write"]>[0]["input"],
  events: TraceEvent[],
): ReportWriteup {
  const failed = events.filter((e): e is ToolCallEvent => e.type === "tool_call" && !e.ok);
  const lastFailure = failed[failed.length - 1];
  const errors = events.filter((e) => e.type === "error");

  const steps: string[] = [];
  for (const e of events) {
    if (e.type === "message" && e.role === "user") steps.push(`User says: "${e.content.slice(0, 160)}"`);
    if (e.type === "tool_call") {
      steps.push(`${e.caller === "agent" ? "Agent calls" : "App calls"} \`${e.tool}\` with ${(JSON.stringify(e.input) ?? "no input").slice(0, 160)}${e.ok ? "" : " → fails"}`);
    }
  }

  const suspected = lastFailure?.error
    ? `\`${lastFailure.tool}\` threw ${lastFailure.error.name}: ${lastFailure.error.message}`
    : errors.length
      ? `Server error: ${(errors[errors.length - 1] as { error: { message: string } }).error.message}`
      : "Unknown — see evidence.";

  const severity: Severity = input.severity ?? (failed.length || errors.length ? "high" : "medium");

  return {
    title: input.title,
    summary: input.agentObservation || input.userDescription || input.title,
    stepsToReproduce: steps.slice(-10),
    expectedBehavior: input.expectedBehavior ?? "Not stated.",
    actualBehavior: input.actualBehavior ?? input.userDescription ?? "See evidence.",
    suspectedCause: suspected,
    severity,
    labels: ["bug", "bugwitness", input.trigger.replace("_", "-")],
  };
}
