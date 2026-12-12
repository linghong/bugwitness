import type { ReportWriter, ReportWriteup, Severity } from "../types";
import { buildTemplateWriteup } from "./template";

export interface LLMWriterOptions {
  apiKey: string;
  /** Model name at your provider. Default: "gpt-4o-mini" (OpenAI). */
  model?: string;
  /** Any OpenAI-compatible endpoint, e.g. OpenRouter, Groq, Together, Ollama. Default: OpenAI. */
  baseURL?: string;
}

/** @deprecated Use LLMWriterOptions. */
export type OpenAIWriterOptions = LLMWriterOptions;

const SYSTEM_PROMPT = `You are BugWitness, a senior QA engineer. You turn an AI agent's bug
observation plus a trace of the session (messages, tool calls with inputs/outputs/errors,
server errors) into a concise, actionable bug report for developers.
Rules:
- Use only facts present in the evidence. Never invent file names, values or causes.
- Steps to reproduce must be concrete (exact inputs, tool names, values).
- suspectedCause should point at the most specific evidence (error message, stack frame,
  tool output that contradicts expectations). Say "unclear" if unclear.
- Personal data has been redacted; keep it redacted.
Respond with JSON only:
{"title": string (<= 80 chars, specific), "summary": string (2-3 sentences),
 "stepsToReproduce": string[], "expectedBehavior": string, "actualBehavior": string,
 "suspectedCause": string, "severity": "low"|"medium"|"high"|"critical", "labels": string[]}`;

const SEVERITIES: Severity[] = ["low", "medium", "high", "critical"];

/**
 * Optional report writer: one LLM call per new bug turns the evidence into a clean report
 * (title, summary, steps, expected vs. actual, suspected cause, severity). It adds no new facts.
 * Works with any provider that speaks the OpenAI chat-completions format (set baseURL + model).
 * Falls back to the template writer if the call fails.
 */
export function llmWriter(opts: LLMWriterOptions): ReportWriter {
  const model = opts.model ?? "gpt-4o-mini";
  const baseURL = (opts.baseURL ?? "https://api.openai.com/v1").replace(/\/$/, "");

  return {
    async write({ input, events, app }) {
      const fallback = buildTemplateWriteup(input, events);
      try {
        const res = await fetch(`${baseURL}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify({
            model,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              { role: "user", content: JSON.stringify({ app, report: input, trace: events }) },
            ],
          }),
        });
        if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
        const data = (await res.json()) as { choices: Array<{ message: { content: string } }> };
        const parsed = JSON.parse(data.choices[0]?.message?.content ?? "{}") as Partial<ReportWriteup>;
        return {
          title: str(parsed.title, fallback.title).slice(0, 120),
          summary: str(parsed.summary, fallback.summary),
          stepsToReproduce: Array.isArray(parsed.stepsToReproduce) && parsed.stepsToReproduce.length
            ? parsed.stepsToReproduce.map(String)
            : fallback.stepsToReproduce,
          expectedBehavior: str(parsed.expectedBehavior, fallback.expectedBehavior),
          actualBehavior: str(parsed.actualBehavior, fallback.actualBehavior),
          suspectedCause: str(parsed.suspectedCause, fallback.suspectedCause),
          severity: SEVERITIES.includes(parsed.severity as Severity) ? (parsed.severity as Severity) : fallback.severity,
          // Template labels plus at most 2 short, lowercase LLM labels, to keep the repo's label list tidy.
          labels: Array.from(new Set([
            ...fallback.labels,
            ...(Array.isArray(parsed.labels) ? parsed.labels.map((l: unknown) => String(l).toLowerCase()).filter((l: string) => /^[a-z][a-z0-9-]{1,20}$/.test(l)).slice(0, 2) : []),
          ])),
        };
      } catch (err) {
        console.warn("[bugwitness] LLM writer failed, using template:", (err as Error).message);
        return fallback;
      }
    },
  };
}

const str = (v: unknown, d: string) => (typeof v === "string" && v.trim() ? v.trim() : d);

/** @deprecated Same as llmWriter; kept for existing code. */
export const openAIWriter = llmWriter;
