# BugWitness

**Let AI agents file actionable bug reports from user complaints and from what they see themselves.**

Your agent is the first to hear "checkout is broken." It is also the first to see a tool throw or return a total that makes no sense. Today that knowledge disappears when the chat ends. BugWitness is a small TypeScript SDK that records what the agent did, asks the user for consent, removes personal data, and files a GitHub issue a developer can act on.

- **Live demo:** **[bugwitness-demo.vercel.app](https://bugwitness-demo.vercel.app)**. Chat with the shop assistant, hit a bug, and let it file the report.
- **Demo app and the issues it filed:** [linghong/bugwitness-demo](https://github.com/linghong/bugwitness-demo) · [filed issues](https://github.com/linghong/bugwitness-demo/issues?q=label%3Ademo-report)

## How it works

```
user complaint ─┐                          ┌─► GitHub Issue (deduped by fingerprint)
                ├─► agent calls report_bug ┼─► Sentry (grouped by fingerprint)
agent notices ──┘   + recorded trace       └─► Slack / any webhook
                    + redaction
                    + LLM write-up
```

1. **Record:** `session.wrapTools(tools)` logs every tool call: its input, output, thrown error and timing. Chat messages and errors go into the same trace.
2. **Decide:** the agent gets a `report_bug` tool. Problems it notices itself are filed quietly. A user's complaint is filed only after the user agrees (see [Permission](#permission)).
3. **Redact:** emails, phone numbers, card numbers, tokens and keys are removed before anything leaves the server.
4. **Write (optional LLM):** an LLM of your choice turns the trace into a title, summary, repro steps, and expected vs. actual behavior. If no LLM is configured, a template writer is used.
5. **Send:** the report goes to GitHub Issues, where the same bug updates its existing issue instead of opening a new one, and to Sentry, webhooks or Slack.
6. **Verify (optional):** a sandbox replays the bug and comments ✅ reproduced or ⚠️ not reproduced on the issue.

## Install

```bash
npm install github:linghong/bugwitness
```

The package ships TypeScript source. In Next.js, add `transpilePackages: ["bugwitness"]` to `next.config.mjs`.

## Quick start

```ts
import { agentView, createBugWitness, githubSink, llmWriter, toOpenAITool } from "bugwitness";

const witness = createBugWitness({
  app: { name: "My Shop", version: "1.4.2" },
  sinks: [githubSink({ token: process.env.GITHUB_TOKEN!, owner: "me", repo: "my-shop" })],
  writer: llmWriter({ apiKey: process.env.OPENAI_API_KEY! }), // optional; see "Any LLM, or none"
  secret: process.env.BUGWITNESS_SECRET, // signs carried-over session state
});

// per request
const session = witness.session({ state: body.witnessState });
const tools = session.wrapTools({ checkout, applyCoupon, searchProducts });
const reportBug = session.reportBugTool(); // { definition, execute }

// give the agent your tools + toOpenAITool(reportBug.definition)  (or toAnthropicTool)
// when it calls report_bug:
const result = await reportBug.execute(args); // full result for you (issue URL etc.)
const forModel = agentView(result);           // what the agent sees: no links or internals
return Response.json({ reply, witnessState: session.exportState() });
```

### Integration checklist (for you or your coding agent)

- **No keys yet? Start with `consoleSink()`.** Reports print to the terminal, so development works without a GitHub token. Add `githubSink` / `sentrySink` only when their env vars are set.
- **Record the chat:** call `session.recordMessage("user", text)` and `session.recordMessage("assistant", reply)` each turn. The permission check for complaints reads these messages.
- **Give the agent `agentView(result)`, never the raw result.** The raw result contains issue URLs and internals that customers shouldn't see.
- **Stateless servers:** send `session.exportState()` to the client with each reply and pass it back as `witness.session({ state })` on the next request, so the trace and pending permission requests survive between messages.
- **TypeScript setup:** the package ships `.ts` source. Run with `tsx` or a bundler (`"moduleResolution": "Bundler"`); in Next.js add `transpilePackages: ["bugwitness"]`.
- **The AI write-up costs one LLM call per new report** (`llmWriter` defaults to OpenAI `gpt-4o-mini`). Leave `writer` out to use the free template.

### Any LLM, or none

The report writer is optional. It is not a second agent: it makes one LLM call per new bug to turn the evidence into a clean report (title, steps, expected vs. actual, suspected cause), adding no new facts. Without one, reports are built from a plain template and no LLM is called. `llmWriter` works with any OpenAI-compatible API through `baseURL` (for example OpenRouter, Groq, Together or a local Ollama server):

```ts
writer: llmWriter({ apiKey, baseURL: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4" }),
```

Or write your own: a writer is any object with `write({ input, events, app })` that returns a `ReportWriteup`. If the LLM call fails, the template is used instead. The agent itself can use OpenAI or Anthropic tool formats (`toOpenAITool`, `toAnthropicTool`).

You can also file reports without the agent, for example from a feedback button or an error boundary, with `session.report({ title, trigger: "manual", userDescription, userConsent: "granted" })`. Consent passed by your own code is trusted.

## Permission

| Situation | What the agent does | Filed? |
|---|---|---|
| A tool fails or returns a clearly wrong result | Files right away (`userConsent: "not_asked"`). It doesn't mention the report and just tells the user simply that something went wrong. | ✅ quietly, technical evidence only (no chat text) |
| The user complains and the agent confirms the bug | Asks "May I send this to our team?" | ✅ only if the user says yes, including their words |
| The user complains but the data is fine | Explains. Silent reports need evidence: a failed tool call, an error, or `relatedTool`. | ❌ |

**The agent can't skip asking.** A complaint is filed only after a permission question (from BugWitness or the agent) and a new user reply. It accepts `"granted"` or `"declined"` only after a new user message arrives. While it waits for the answer, it also refuses silent reports, so the agent can't re-file the complaint quietly. Set `requireConsent: true` to require permission for every report.

**Nothing internal reaches the user.** `agentView(result)` gives the agent only `{ reported, alreadyKnown, note }`, without issue links, error messages or sink details. Give your agent generic tool errors too, since BugWitness keeps the real ones for the issue.

## Model requirements

BugWitness relies on the agent's judgment: whether a result is wrong, whether a complaint is a real bug, whether a request is an attack. **Use a capable model for your agent.** Small models make these calls badly.

| Model (agent) | Status | What we saw in the demo's scenario tests |
|---|---|---|
| `gpt-4.1` | ✅ Tested, used by the live demo | 10 of 10 scenarios correct, and faster than `gpt-4.1-mini` |
| `gpt-4.1-mini` | ✅ Tested, recommended minimum | 12 of 12 scenarios correct: quiet reports for crashes and wrong totals, permission asked for complaints, no report when nothing was wrong |
| Stronger models (`gpt-4.1`, Claude Sonnet / Opus, …) | 👍 Expected to work | Not yet tested |
| Claude Haiku 4.5 or newer | 👍 Expected to work | Not yet tested |
| `gpt-4o-mini` and similar small models | ❌ Not recommended | With prompt-only rules it claimed consent it never asked for, filed after the user said "no", missed a wrong total, and filed reports when nothing was wrong |

BugWitness can't choose your agent's model. Your app runs the agent, and BugWitness only sees its `report_bug` calls. This table is guidance, not something the SDK enforces.

### Protections that don't depend on the model

Even strong models can be tricked, so the rules that must never break are enforced in code:

- **Consent can't be faked.** A complaint is filed only after the user was asked and replied in a new message, and "no" means nothing is sent.
- **Quiet reports need evidence:** a failed tool call, a recorded error, or a named `relatedTool`.
- **Quiet reports carry no chat text,** only technical evidence.
- **Limits:** at most 5 reports per session, each bug filed once per session, and repeat comments on an issue capped at 10.
- **Redaction:** personal data and secrets are removed before anything reaches the report writer or a sink.
- **No internals to the agent:** `agentView()` returns no links or error details.

Rate limiting and token limits for your agent endpoint belong in your app. The demo shows one way to do this.

## No duplicate spam

Each report gets a **fingerprint**: the failing tool plus its normalized error message. For bugs where nothing throws, it's the tool the agent names in `relatedTool`. You can also set your own `fingerprint`.

| Situation | What happens |
|---|---|
| Same bug reported twice in one session | Sent only once. The second call returns `duplicate: true` and the original issue URL. |
| Same bug from a different user, issue still open | No new issue. A "seen again" comment with that user's words is added. |
| Issue already has 10 comments (`maxCommentsPerIssue`) | Repeats are still recognized, but nothing more is written to GitHub. |
| Issue was closed (fixed) and the bug comes back | A new issue is opened, because that's a regression. |
| More than 5 reports in one session (`maxReportsPerSession`) | Refused. |

## Verified reproduction (sandboxes)

AI-filed reports can be wrong. BugWitness can **prove them**: after a new bug is filed, a verifier replays the failing step in a throwaway sandbox and comments the result on the issue.

> ### 🧪 Sandbox verification (sandcovery)
> ✅ **Reproduced** in an isolated sandbox · 19.0 s
> > Total is $273.90 but subtotal $249.00 − discount $24.90 = $224.10

```ts
import { sandcoveryVerifier } from "bugwitness";

createBugWitness({
  // ...
  verifier: sandcoveryVerifier({
    apiKey: process.env.SANDCOVERY_API_KEY!,
    recipe: (report) => ({
      files: { "replay.ts": buildReplayScript(report) },   // your code + the recorded inputs
      command: "node --experimental-strip-types replay.ts", // prints BUGWITNESS_RESULT {...}
    }),
  }),
  background: (task) => after(task), // Next.js/Vercel: verify after the response is sent
});
```

- **[Sandcovery](https://www.sandcovery.com)** provides the sandboxes: create, run, delete, over plain HTTPS, so it works from serverless functions. Each sandbox deletes itself after `ttlSeconds` even if cleanup fails.
- **You write the recipe**, because only your app knows how to replay its own actions. It returns the files and a command. The command prints `BUGWITNESS_RESULT {"reproduced": true, "detail": "..."}`. The demo's [`lib/repro.ts`](https://github.com/linghong/bugwitness-demo/blob/main/lib/repro.ts) replays the recorded cart and tool call against the real shop code.
- **Outcomes:** ✅ reproduced, ⚠️ could not reproduce (a likely false alarm), or ❔ inconclusive.
- **Only new bugs are verified.** Repeats don't start sandboxes. A failing verifier never blocks or breaks reporting.
- **`Verifier` is an interface,** so other sandboxes (Docker, E2B, …) can be plugged in the same way.

## Sentry

```ts
sinks: [githubSink({ ... }), sentrySink({ dsn: process.env.SENTRY_DSN! })]
```

Sentry catches errors your code throws. A silent bug, like a coupon that raises the total, **never throws**, so it never reaches Sentry unless you write a check for it. BugWitness sends the bugs your agent finds, so they show up next to your crashes:

- **Crashes** arrive as exceptions with a stack trace. **Silent bugs** arrive as messages tagged `bugwitness.crash: no (silent bug)`.
- Events are grouped by the BugWitness fingerprint, so repeats of a bug become one Sentry issue.
- The agent's trace appears as breadcrumbs. The write-up (summary, steps to reproduce, expected vs. actual) and the GitHub issue link appear under the **bugwitness** context. Put `sentrySink` after `githubSink` to get that link.
- It talks to Sentry's API directly, so there's no `@sentry/node` dependency. The DSN can only send events, not read them.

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

A Docker verifier for self-hosting, a browser context collector, Linear and Jira sinks, and an npm release.

## License

MIT
