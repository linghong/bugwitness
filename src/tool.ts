export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/**
 * Provider-neutral JSON-schema tool definition. Use `toOpenAITool` / `toAnthropicTool`
 * to adapt it, or pass `name/description/parameters` to any agent framework.
 */
export const reportBugToolDefinition: ToolDefinition = {
  name: "report_bug",
  description: [
    "File a bug report with the developers of this app. BugWitness automatically attaches the",
    "session trace (tool calls with inputs/outputs/errors, server errors, conversation) so you do",
    "NOT need to copy technical details — describe what happened in plain words.",
    "Use it when (a) the user complains that something is broken, confusing or wrong, or",
    "(b) YOU notice something wrong: a tool error, a result that contradicts other data",
    "(e.g. a total that does not add up), missing/invalid fields, or behaviour that contradicts the docs.",
    "Do not report user mistakes or feature requests. Before calling, briefly tell the user what",
    "you will report and ask permission; set userConsented=true only after they agree.",
  ].join(" "),
  parameters: {
    type: "object",
    properties: {
      title: { type: "string", description: "Short, specific title, e.g. 'Checkout fails with gift wrap enabled'." },
      trigger: {
        type: "string",
        enum: ["user_complaint", "agent_observation"],
        description: "user_complaint if the user reported it; agent_observation if you noticed it yourself.",
      },
      userDescription: {
        type: "string",
        description: "The user's own words about the problem, quoted verbatim. Leave empty if the user did not describe a problem.",
      },
      agentObservation: { type: "string", description: "What you observed, including what looked wrong and why." },
      expectedBehavior: { type: "string" },
      actualBehavior: { type: "string" },
      severity: { type: "string", enum: ["low", "medium", "high", "critical"] },
      relatedTool: {
        type: "string",
        description: "If nothing errored but a tool returned a wrong-looking result, the name of that tool.",
      },
      userConsented: { type: "boolean", description: "True only if the user agreed to send this report." },
    },
    required: ["title", "trigger", "agentObservation", "userConsented"],
    additionalProperties: false,
  },
};

/** OpenAI Chat Completions / Responses `tools` entry. */
export function toOpenAITool(def: ToolDefinition = reportBugToolDefinition) {
  return { type: "function" as const, function: { name: def.name, description: def.description, parameters: def.parameters } };
}

/** Anthropic Messages API `tools` entry. */
export function toAnthropicTool(def: ToolDefinition = reportBugToolDefinition) {
  return { name: def.name, description: def.description, input_schema: def.parameters };
}
