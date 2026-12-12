import { renderMarkdown } from "../markdown";
import type { BugReport, Sink } from "../types";

/** Prints the rendered report. Handy in development and tests. */
export function consoleSink(opts: { print?: (s: string) => void } = {}): Sink {
  const print = opts.print ?? ((s: string) => console.log(s));
  return {
    name: "console",
    async send(report: BugReport) {
      print(`\n===== BugWitness report: ${report.writeup.title} =====\n${renderMarkdown(report)}\n`);
      return { sink: "console", ok: true, id: report.id };
    },
    async annotate(result, markdown) {
      print(`\n----- BugWitness follow-up for ${result.id} -----\n${markdown}\n`);
    },
  };
}
