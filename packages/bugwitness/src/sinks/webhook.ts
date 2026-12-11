import type { BugReport, Sink, SinkResult } from "../types";

export interface WebhookSinkOptions {
  url: string;
  /**
   * "json" posts the full report. "slack" posts a Slack/Discord-compatible
   * `{ text }` message (Slack incoming webhooks, Discord's /slack endpoint). Links created by
   * earlier sinks (e.g. the GitHub issue) are included.
   */
  format?: "json" | "slack";
  headers?: Record<string, string>;
}

export function webhookSink(opts: WebhookSinkOptions): Sink {
  return {
    name: opts.format === "slack" ? "slack" : "webhook",
    async send(report: BugReport): Promise<SinkResult> {
      const sinkName = opts.format === "slack" ? "slack" : "webhook";
      try {
        const body =
          opts.format === "slack"
            ? {
                text: `🐞 *BugWitness* — ${report.writeup.title}\n*Severity:* ${report.writeup.severity} · *Trigger:* ${report.input.trigger.replace("_", " ")}\n${report.writeup.summary}\n*Suspected cause:* ${report.writeup.suspectedCause}${report.links?.length ? `\n${report.links.join("\n")}` : ""}`,
              }
            : report;
        const res = await fetch(opts.url, {
          method: "POST",
          headers: { "content-type": "application/json", ...opts.headers },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw new Error(`Webhook ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return { sink: sinkName, ok: true };
      } catch (err) {
        return { sink: sinkName, ok: false, error: (err as Error).message };
      }
    },
  };
}
