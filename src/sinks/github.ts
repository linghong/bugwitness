import { fingerprintMarker, renderMarkdown } from "../markdown";
import type { BugReport, Sink, SinkResult } from "../types";

export interface GitHubSinkOptions {
  /** Fine-grained token with "Issues: read & write" on the target repo only. Keep it server-side. */
  token: string;
  owner: string;
  repo: string;
  labels?: string[];
  /** Comment on an existing open issue with the same fingerprint instead of opening a duplicate. Default true. */
  dedupe?: boolean;
  /**
   * Stop adding "seen again" comments once an issue has this many comments
   * (repeats are still detected and linked, just silently). Default 10. 0 = never comment.
   */
  maxCommentsPerIssue?: number;
}

export function githubSink(opts: GitHubSinkOptions): Sink {
  const api = `https://api.github.com/repos/${opts.owner}/${opts.repo}`;
  const headers = {
    authorization: `Bearer ${opts.token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "content-type": "application/json",
    "user-agent": "bugwitness-sdk",
  };

  return {
    name: "github",
    async send(report: BugReport): Promise<SinkResult> {
      try {
        if (opts.dedupe !== false) {
          const existing = await findOpenIssue(report.fingerprint);
          if (existing) {
            const maxComments = opts.maxCommentsPerIssue ?? 10;
            if ((existing.comments ?? 0) >= maxComments) {
              return { sink: "github", ok: true, url: existing.html_url, id: existing.number, duplicate: true };
            }
            await gh(`${api}/issues/${existing.number}/comments`, {
              method: "POST",
              body: JSON.stringify({
                body: `🔁 **BugWitness saw this again** (${report.input.trigger.replace("_", " ")}, ${report.createdAt}).\n\n${report.input.userDescription ? `User: > ${report.input.userDescription}\n\n` : ""}${report.input.agentObservation ? `Agent: > ${report.input.agentObservation}\n\n` : ""}<sub>report \`${report.id}\` · session \`${report.sessionId}\`</sub>`,
              }),
            });
            return { sink: "github", ok: true, url: existing.html_url, id: existing.number, duplicate: true };
          }
        }
        const labels = Array.from(new Set([...(opts.labels ?? []), ...report.writeup.labels, `severity:${report.writeup.severity}`]));
        const issue = (await gh(`${api}/issues`, {
          method: "POST",
          body: JSON.stringify({ title: `[BugWitness] ${report.writeup.title}`, body: renderMarkdown(report), labels }),
        })) as { number: number; html_url: string };
        return { sink: "github", ok: true, url: issue.html_url, id: issue.number };
      } catch (err) {
        return { sink: "github", ok: false, error: (err as Error).message };
      }
    },
    async annotate(result: SinkResult, markdown: string) {
      if (typeof result.id !== "number") return;
      await gh(`${api}/issues/${result.id}/comments`, { method: "POST", body: JSON.stringify({ body: markdown }) });
    },
  };

  async function findOpenIssue(fp: string) {
    const issues = (await gh(`${api}/issues?state=open&labels=bugwitness&per_page=100`)) as Array<{
      number: number;
      html_url: string;
      comments?: number;
      body?: string | null;
      pull_request?: unknown;
    }>;
    const marker = fingerprintMarker(fp);
    return issues.find((i) => !i.pull_request && i.body?.includes(marker));
  }

  async function gh(url: string, init: RequestInit = {}) {
    const res = await fetch(url, { ...init, headers });
    if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }
}
