import type { BugReport, TraceEvent, Verification } from "./types";

export function fingerprintMarker(fp: string) {
  return `<!-- bugwitness:fingerprint=${fp} -->`;
}

const TRIGGER_LABEL: Record<string, string> = {
  user_complaint: "🗣️ User complaint",
  agent_observation: "🤖 Agent observation",
  manual: "✍️ Manual",
};

export function renderMarkdown(r: BugReport): string {
  const w = r.writeup;
  const lines: string[] = [];
  lines.push(`> Filed by **BugWitness** · ${TRIGGER_LABEL[r.input.trigger] ?? r.input.trigger} · severity **${w.severity}** · ${r.app.name}${r.app.version ? ` v${r.app.version}` : ""}${r.app.environment ? ` (${r.app.environment})` : ""}`);
  lines.push("");
  lines.push("## Summary", w.summary, "");
  if (r.input.userDescription) lines.push("## What the user said", quote(r.input.userDescription), "");
  if (r.input.agentObservation) lines.push("## What the agent observed", quote(r.input.agentObservation), "");
  lines.push("## Steps to reproduce", ...w.stepsToReproduce.map((s, i) => `${i + 1}. ${s}`), "");
  lines.push("## Expected", w.expectedBehavior, "", "## Actual", w.actualBehavior, "");
  lines.push("## Suspected cause", w.suspectedCause, "");

  const failures = r.evidence.failedToolCalls;
  const errors = r.evidence.errors;
  if (failures.length || errors.length) {
    lines.push("## Errors captured");
    for (const f of failures) {
      lines.push(`**\`${f.tool}\`** (${f.caller}, ${f.durationMs} ms) — ${f.error ? `${f.error.name}: ${f.error.message}` : "returned an error"}`);
      lines.push("```json", JSON.stringify({ input: f.input, output: f.output }, null, 2), "```");
      if (f.error?.stack) lines.push("<details><summary>Stack trace</summary>", "", "```", f.error.stack, "```", "</details>");
      lines.push("");
    }
    for (const e of errors) {
      lines.push(`**${e.error.name}: ${e.error.message}**`);
      if (e.error.stack) lines.push("```", e.error.stack, "```");
      lines.push("");
    }
  }

  lines.push("<details><summary>Session timeline (" + r.evidence.events.length + " events)</summary>", "");
  lines.push("| Time | Event | Detail |", "|---|---|---|");
  for (const e of r.evidence.events) lines.push(`| ${e.at.slice(11, 19)} | ${eventLabel(e)} | ${cell(eventDetail(e))} |`);
  lines.push("", "</details>", "");

  if (r.evidence.clientContext) {
    lines.push("<details><summary>Client context</summary>", "", "```json", JSON.stringify(r.evidence.clientContext, null, 2), "```", "</details>", "");
  }
  lines.push("<details><summary>Runtime</summary>", "", "```json", JSON.stringify(r.evidence.runtime, null, 2), "```", "</details>", "");
  lines.push("---", `<sub>Report \`${r.id}\` · session \`${r.sessionId}\` · fingerprint \`${r.fingerprint}\` · personal data redacted · user consent: ${(r.input.userConsent ?? "not_asked").replace("_", " ")}</sub>`);
  lines.push(fingerprintMarker(r.fingerprint));
  return lines.join("\n");
}

const quote = (s: string) => s.split("\n").map((l) => `> ${l}`).join("\n");
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 180);

function eventLabel(e: TraceEvent): string {
  switch (e.type) {
    case "message": return e.role === "user" ? "💬 user" : "🤖 assistant";
    case "tool_call": return `${e.ok ? "🔧" : "❌"} ${e.caller === "agent" ? "agent tool" : "app call"}`;
    case "error": return "💥 error";
    case "log": return `📝 ${e.level}`;
  }
}

function eventDetail(e: TraceEvent): string {
  switch (e.type) {
    case "message": return e.content;
    case "tool_call": return `\`${e.tool}\`(${JSON.stringify(e.input)}) → ${e.ok ? JSON.stringify(e.output) : e.error ? `${e.error.name}: ${e.error.message}` : JSON.stringify(e.output)}`;
    case "error": return `${e.error.name}: ${e.error.message}`;
    case "log": return e.message;
  }
}

const VERDICT: Record<Verification["status"], string> = {
  reproduced: "✅ **Reproduced**",
  not_reproduced: "⚠️ **Could not reproduce**: possibly a false alarm, or it depends on state the replay doesn't have",
  inconclusive: "❔ **Inconclusive**",
};

/** Follow-up note posted after a sandbox re-ran the bug. */
export function renderVerification(v: Verification): string {
  const lines = [
    `### 🧪 Sandbox verification (${v.verifier})`,
    `${VERDICT[v.status]} in an isolated sandbox · ${(v.durationMs / 1000).toFixed(1)} s`,
    "",
    `> ${v.detail}`,
  ];
  if (v.output) lines.push("", "<details><summary>Sandbox output</summary>", "", "```", v.output, "```", "</details>");
  return lines.join("\n");
}
