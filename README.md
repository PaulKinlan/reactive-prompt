# Reactive Prompt

Reactive LLM prompts built on [Preact Signals](https://github.com/preactjs/signals).

`prompt` is a tagged template literal that returns a **signal**. Interpolate any
value — including other signals — and whenever one of those signals changes the
prompt re-runs and the returned signal updates. Because the result is itself a
signal, prompts chain naturally: the output of one prompt can be the input of
the next, and only the prompts downstream of a change are re-run.

- **Providers:** Chrome Built-in AI (Gemini Nano), Vercel AI SDK models, Gemini,
  Claude, OpenAI, Ollama, or any custom `run(prompt, { signal })` function.
- **Cancellation built in:** when a dependency changes while a request is in
  flight, the stale request is aborted with an `AbortSignal` and its late
  result is discarded — a slow completion can never overwrite a newer one.
- **Pay for what you import:** every provider is a separate entrypoint, and the
  AI SDK adapter has zero runtime dependencies.

## Quickstart

```bash
npm install @paulkinlan/reactive-prompt @preact/signals-core
```

```js
import { prompt } from "@paulkinlan/reactive-prompt/chrome";
import { signal, effect } from "@preact/signals-core";

const name = signal("Paul");
const greeting = prompt`Say "Hello ${name}" in French.`;

effect(() => {
  if (greeting.value) console.log(greeting.value);
});

// Re-runs the prompt (and aborts the previous request if it is still running).
setTimeout(() => (name.value = "Serene"), 2000);
```

## Architecture

```mermaid
flowchart LR
  S1["signal(s) / values"] --> T["prompt tagged template"]
  T --> A["accumulate: interpolated prompt text (computed on change)"]
  A --> E["effect: new AbortController per run, aborts previous run"]
  E --> R["provider runner(text, { signal, onChunk })"]
  R -->|"latest run only"| O["returned signal"]
  O --> N["next prompt using this output (chaining)"]
  O --> UI["effect / UI"]
```

1. `accumulate` joins the template strings with the current value of every
   interpolated signal (configuration objects are stripped from the text).
2. An `effect` watches that text. On every change it aborts the previous
   run's `AbortController` and starts a new run with a fresh `AbortSignal`.
3. The provider runner sends the request, forwarding the `AbortSignal` to the
   SDK (`fetch`, `LanguageModel.create/prompt`, `doGenerate`, ...).
4. Only the latest run may write to the returned signal (streaming chunks
   included). Abort errors are swallowed; real errors are logged (or sent to
   your `onError`).

## Entrypoints

| Import | Provider | Notes |
| --- | --- | --- |
| `@paulkinlan/reactive-prompt/chrome` | Chrome Built-in AI Prompt API | `self.LanguageModel`, falls back to legacy `self.ai.languageModel` |
| `@paulkinlan/reactive-prompt/ai-sdk` | Any [Vercel AI SDK](https://ai-sdk.dev) `LanguageModel` | No `ai` dependency required |
| `@paulkinlan/reactive-prompt/gemini` | Gemini API (`@google/genai`) | Needs `key` |
| `@paulkinlan/reactive-prompt/claude` | Anthropic (`@anthropic-ai/sdk`) | Needs `key` |
| `@paulkinlan/reactive-prompt/openai` | OpenAI (`openai`) | Needs `key`, supports `baseURL` |
| `@paulkinlan/reactive-prompt/ollama` | Ollama (`ollama/browser`) | Defaults to `llama3.2` |
| `@paulkinlan/reactive-prompt/core` | Bring your own runner | `createPrompt`, `disposePrompt`, `abortPrompt` |
| `@paulkinlan/reactive-prompt` | Everything above | Pulls in every SDK |

## Prompt chaining

```js
import { prompt } from "@paulkinlan/reactive-prompt/chrome";
import { signal, effect } from "@preact/signals-core";

const nameSignal = signal("Paul Kinlan");

const person = prompt`Using "${nameSignal}", extract first name and surname. Return JSON.`;
const form = prompt`Create an HTML form with fields for: ${person}. Return only HTML.`;

effect(() => {
  // Model output is untrusted: render it as text, or sanitize before using as HTML.
  output.textContent = form.value ?? "";
});

setTimeout(() => (nameSignal.value = "Jack Jones"), 5000);
```

## Configuration

Settings are passed by interpolating a `PromptConfiguration` subclass anywhere
in the template. It is removed from the text sent to the model.

```js
import { prompt, ChromePromptConfiguration } from "@paulkinlan/reactive-prompt/chrome";

const config = new ChromePromptConfiguration({ temperature: 0.5, topK: 10 });
const response = prompt`${config}Say "hello ${name}".`;
```

## Chrome Built-in AI

Uses the [Prompt API](https://developer.chrome.com/docs/ai/prompt-api)
(`LanguageModel`); see the Chrome docs for current platform/flag requirements.
Older builds exposing `self.ai.languageModel` (with `capabilities()`) are
supported automatically.

`ChromePromptConfiguration` options:

| Option | Description |
| --- | --- |
| `temperature`, `topK` | Sampling params (falls back to `LanguageModel.params()` defaults when available) |
| `stream` | Use `promptStreaming()` and update the signal as chunks arrive |
| `responseConstraint` | JSON Schema / RegExp for structured output |
| `initialPrompts` | System / few-shot messages for the session |
| `expectedInputs`, `expectedOutputs` | Modalities and languages (also used for `availability()`) |
| `allowDownload` | Allow `create()` to download the model when availability is `downloadable` (needs a user gesture) |
| `monitor` | `create({ monitor })` hook for download progress |
| `debug` | Log prompts and responses |

A fresh session is created for each run and destroyed afterwards; the run's
`AbortSignal` is passed to both `create()` and `prompt()`.

## Vercel AI SDK

The `/ai-sdk` adapter accepts any AI SDK `LanguageModel` (`@ai-sdk/openai`,
`@ai-sdk/google`, `@ai-sdk/anthropic`, community providers, or a mock). It calls
the model's `doGenerate` / `doStream` directly, so you don't need the `ai`
package installed at all:

```js
import { prompt, AISDKPromptConfiguration } from "@paulkinlan/reactive-prompt/ai-sdk";
import { createOpenAI } from "@ai-sdk/openai";

const openai = createOpenAI({ apiKey: "..." });
const config = new AISDKPromptConfiguration({
  model: openai("gpt-4.1-mini"),
  system: "Answer in one sentence.",
  temperature: 0.3,
  stream: true, // optional: progressive updates via doStream
});

const answer = prompt`${config}What is ${topic}?`;
```

Want the full AI SDK pipeline (middleware, telemetry, gateway model ids)? Pass
`generateText` / `streamText` from `ai` and they are used instead:

```js
import { generateText, streamText } from "ai";

const config = new AISDKPromptConfiguration({
  model: "openai/gpt-5-mini", // gateway id
  generateText,
  streamText,
});
```

Supported options: `model`, `generateText`, `streamText`, `stream`, `system`,
`temperature`, `topP`, `topK`, `maxOutputTokens`, `providerOptions`, `debug`.
`runAISDK(config, text, { signal })` is exported for one-off calls.

## Bring your own runner

`createPrompt(run)` turns any async function into a reactive `prompt` tag with
the same abort and stale-result guarantees:

```js
import { createPrompt, disposePrompt } from "@paulkinlan/reactive-prompt/core";

const prompt = createPrompt(async (text, { signal, onChunk }) => {
  const res = await fetch("/api/generate", { method: "POST", body: text, signal });
  return res.text();
});

const summary = prompt`Summarize: ${article}`;

// Later: abort any in-flight call and stop reacting.
disposePrompt(summary);
```

`run` receives `(promptText, { signal, configuration, onChunk })`. Call
`onChunk(textSoFar)` to stream partial output. Pass `{ onError }` as the
second argument to `createPrompt` to handle errors yourself.

## Cancellation

- Changing a dependency aborts the in-flight request (`AbortError` with
  `stale: true`) and starts a new one.
- `abortPrompt(result)` aborts the current request but keeps reacting.
- `disposePrompt(result)` aborts and stops reacting to future changes.

## Gemini, Claude, OpenAI and Ollama

These require a configuration with your API key (except Ollama). Never ship
production API keys to the browser — use a server-side proxy (`baseURL`) instead.

```js
import { prompt, GeminiPromptConfiguration } from "@paulkinlan/reactive-prompt/gemini";
const config = new GeminiPromptConfiguration({ key, model: "gemini-3-flash-preview" });
const response = prompt`${config}Just say the words "hello ${name}".`;
```

```js
import { prompt, ClaudePromptConfiguration } from "@paulkinlan/reactive-prompt/claude";
const config = new ClaudePromptConfiguration({ key, dangerouslyAllowBrowser: true });
```

```js
import { prompt, OpenAIPromptConfiguration } from "@paulkinlan/reactive-prompt/openai";
const config = new OpenAIPromptConfiguration({ key, baseURL: "https://my-proxy.example/v1" });
```

```js
import { prompt, OllamaPromptConfiguration } from "@paulkinlan/reactive-prompt/ollama";
const config = new OllamaPromptConfiguration({ model: "llama3.2", host: "http://127.0.0.1:11434" });
```

All provider configurations accept `temperature`, `topP`, `topK` (where
supported), `maxOutputTokens`, `model` and `debug`.

## Development

```bash
npm ci
npm run check   # syntax check
npm test        # Vitest
npm run build   # Vite library build -> dist/
npm run dev     # demos in demo/
```
