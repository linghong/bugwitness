# BugWitness

**Let AI agents file actionable bug reports from user complaints and from what they see themselves.**

Your agent is the first to hear "checkout is broken." It is also the first to see a tool throw or return a total that makes no sense. Today that knowledge disappears when the chat ends. BugWitness is a small TypeScript SDK that records what the agent did, asks the user for consent, removes personal data, and files a GitHub issue a developer can act on.

- **Live demo:** _<Vercel URL>_. Chat with the shop assistant, hit a bug, and let it file the report.
- **Demo app and the issues it filed:** [linghong/bugwitness-demo](https://github.com/linghong/bugwitness-demo) · [filed issues](https://github.com/linghong/bugwitness-demo/issues?q=label%3Ademo-report)

## How it works

```
user complaint ─┐                          ┌─► GitHub Issue (deduped by fingerprint)
                ├─► agent calls report_bug ┤
agent notices ──┘   + recorded trace       └─► Slack / any webhook
                    + redaction
                    + LLM write-up
```

1. **Record:** `session.wrapTools(tools)` logs every tool call: its input, output, thrown error and timing. Chat messages and errors go into the same trace.
2. **Ask:** the agent gets a `report_bug` tool. It asks the user before filing, and nothing is sent unless `userConsented: true`.
3. **Redact:** emails, phone numbers, card numbers, tokens and keys are removed before anything leaves the server.
4. **Write:** an LLM turns the trace into a title, summary, repro steps, and expected vs. actual behavior. If no LLM is configured, a template writer is used.
5. **Send:** the report goes to GitHub Issues, where the same bug updates its existing issue instead of opening a new one, and to webhooks or Slack.

## Install

```bash
npm install github:linghong/bugwitness
```

The package ships TypeScript source. In Next.js, add `transpilePackages: ["bugwitness"]` to `next.config.mjs`.

## Quick start

```ts
import { createBugWitness, githubSink, openAIWriter, toOpenAITool } from "bugwitness";

const witness = createBugWitness({
  app: { name: "My Shop", version: "1.4.2" },
  sinks: [githubSink({ token: process.env.GITHUB_TOKEN!, owner: "me", repo: "my-shop" })],
  writer: openAIWriter({ apiKey: process.env.OPENAI_API_KEY! }),
  secret: process.env.BUGWITNESS_SECRET, // signs carried-over session state
});

// per request
const session = witness.session({ state: body.witnessState });
const tools = session.wrapTools({ checkout, applyCoupon, searchProducts });
const reportBug = session.reportBugTool(); // { definition, execute }

// give the agent your tools + toOpenAITool(reportBug.definition)  (or toAnthropicTool)
// when it calls report_bug → await reportBug.execute(args)
return Response.json({ reply, witnessState: session.exportState() });
```

You can also file reports without the agent, for example from a feedback button or an error boundary, with `session.report({ title, trigger, userDescription, userConsented: true })`.

## No duplicate spam

Each report gets a **fingerprint**: the failing tool plus its normalized error message. For bugs where nothing throws, it's the tool the agent names in `relatedTool`. You can also set your own `fingerprint`.

| Situation | What happens |
|---|---|
| Same bug reported twice in one session | Sent only once. The second call returns `duplicate: true` and the original issue URL. |
| Same bug from a different user, issue still open | No new issue. A "seen again" comment with that user's words is added. |
| Issue already has 10 comments (`maxCommentsPerIssue`) | Repeats are still recognized, but nothing more is written to GitHub. |
| Issue was closed (fixed) and the bug comes back | A new issue is opened, because that's a regression. |
| More than 5 reports in one session (`maxReportsPerSession`) | Refused. |

## Sending issues to a private repo

The issues can go to any repo your token can access, including a private one:

1. Create a fine-grained token at github.com/settings/personal-access-tokens/new. Set **Repository access** to only your repo and **Permissions** to only **Issues: Read and write**.
2. `githubSink({ token, owner: "your-org", repo: "your-private-repo" })`

Keep the token in a server-side environment variable. It must never reach the browser.

## Security

- Personal data is redacted before reports are written or sent, and you can add your own rules with `redact`.
- Consent is required by default, and each session can file at most 5 reports.
- Session state carried by the client is HMAC-signed, so users can't forge evidence.

## Development

```bash
npm install
npm test        # node:test via tsx
npm run typecheck
```

## Roadmap

A browser context collector, a Sentry sink, Linear and Jira sinks, replay links, and an npm release.

## License

MIT
