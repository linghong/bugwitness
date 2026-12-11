import { consoleSink, createBugWitness, githubSink, openAIWriter, webhookSink, type Sink } from "bugwitness";

/**
 * One BugWitness instance per server. Secrets come from environment variables
 * (Vercel → Project → Settings → Environment Variables) and never reach the browser.
 */
function buildSinks(): Sink[] {
  const sinks: Sink[] = [];
  const { GITHUB_TOKEN, GITHUB_REPO, SLACK_WEBHOOK_URL } = process.env;
  if (GITHUB_TOKEN && GITHUB_REPO) {
    const [owner, repo] = GITHUB_REPO.split("/");
    sinks.push(githubSink({ token: GITHUB_TOKEN, owner: owner!, repo: repo!, labels: ["demo-report"] }));
  }
  if (SLACK_WEBHOOK_URL) sinks.push(webhookSink({ url: SLACK_WEBHOOK_URL, format: "slack" }));
  if (!sinks.length || process.env.NODE_ENV !== "production") sinks.push(consoleSink());
  return sinks;
}

export const witness = createBugWitness({
  app: { name: "Pinecone Supply Co. (BugWitness demo)", version: "1.4.2", environment: process.env.VERCEL_ENV ?? "local" },
  sinks: buildSinks(),
  writer: process.env.OPENAI_API_KEY
    ? openAIWriter({ apiKey: process.env.OPENAI_API_KEY, model: process.env.OPENAI_REPORT_MODEL ?? process.env.OPENAI_MODEL })
    : undefined,
  secret: process.env.BUGWITNESS_SECRET ?? "dev-only-secret-change-me",
  maxReportsPerSession: 5,
});
