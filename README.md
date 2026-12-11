# BugWitness

**Let AI agents file actionable bug reports from user complaints and from what they see themselves.**

Your agent is the first to hear "checkout is broken." It is also the first to see a tool throw or return a total that makes no sense. Today that knowledge disappears when the chat ends. BugWitness is a small TypeScript SDK that records what the agent did, asks the user for consent, removes personal data, and files a GitHub issue a developer can act on.

- **Live demo:** _<Vercel URL>_
- **Reports filed by the demo:** _<github.com/OWNER/bugwitness-demo-reports/issues>_

## How it works

```
user complaint ─┐                         ┌─► GitHub Issue (deduped by fingerprint)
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

## Quick start

```ts
import { createBugWitness, githubSink, openAIWriter } from "bugwitness";

const witness = createBugWitness({
  app: { name: "My Shop", version: "1.4.2" },
  sinks: [githubSink({ token: process.env.GITHUB_TOKEN!, owner: "me", repo: "my-shop" })],
  writer: openAIWriter({ apiKey: process.env.OPENAI_API_KEY! }),
  secret: process.env.BUGWITNESS_SECRET, // signs carried-over session state
});

// per request
const session = witness.session({ state: body.witnessState });
const tools = session.wrapTools({ checkout, applyCoupon, searchProducts });
const reportBug = session.reportBugTool(); // { definition, execute }, works with any LLM tool format

// ...run your agent with tools + reportBug.definition...
return Response.json({ reply, witnessState: session.exportState() });
```

`toOpenAITool()` and `toAnthropicTool()` convert the `report_bug` definition into each provider's tool format.

## Demo app: Pinecone Supply Co.

The demo at `apps/demo` is a small outdoor-gear shop with a chat assistant. It has three planted bugs:

| Bug | Kind | How the report is triggered |
|---|---|---|
| Checkout with gift wrap throws `TypeError` | crash | the agent sees the tool error and offers to report it |
| A coupon *raises* the total | silent logic bug | the user complains and the agent files it |
| Trail Socks have no price | data bug | the agent notices `NaN` in the results |

## Run locally

```bash
npm install
cp apps/demo/.env.example apps/demo/.env.local   # fill in keys
npm run dev        # http://localhost:3000
npm test           # SDK tests
```

Without a GitHub token, reports are printed to the server console.

## Security

- Secrets stay on the server in environment variables and never reach the browser.
- Use a fine-grained GitHub token limited to one repo, with only **Issues: read & write**.
- Session state carried by the client is HMAC-signed, so users can't forge evidence.
- Built-in limits: consent is required, at most 5 reports per session, and the demo rate-limits requests by IP.

## Roadmap

A browser context collector, a Sentry sink, Linear and Jira sinks, and replay links.

## License

MIT
