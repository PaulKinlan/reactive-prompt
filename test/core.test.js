import { describe, test, expect, vi, afterEach } from "vitest";
import { signal, computed, effect } from "@preact/signals-core";

import {
  createPrompt,
  disposePrompt,
  abortPrompt,
  PromptConfiguration,
} from "../lib/index.js";
import { prompt as aiSdkPrompt, AISDKPromptConfiguration, runAISDK } from "../lib/ai-sdk.js";
import {
  prompt as chromePrompt,
  ChromePromptConfiguration,
  getLanguageModelAPI,
} from "../lib/chrome.js";

function waitFor(sig, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let dispose;
    const timer = setTimeout(() => {
      dispose?.();
      reject(new Error(`Timed out; last value: ${JSON.stringify(sig.value)}`));
    }, timeoutMs);
    dispose = effect(() => {
      const value = sig.value;
      if (predicate(value)) {
        clearTimeout(timer);
        queueMicrotask(() => dispose());
        resolve(value);
      }
    });
  });
}

/** A controllable fake LLM: each call returns a deferred the test resolves. */
function deferredRunner() {
  const calls = [];
  const run = vi.fn((text, { signal }) => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    calls.push({ text, signal, resolve, reject });
    return promise;
  });
  return { run, calls };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("core: AbortSignal cancellation on signal re-trigger", () => {
  test("aborts the in-flight call when a dependency changes", async () => {
    const { run, calls } = deferredRunner();
    const prompt = createPrompt(run);
    const topic = signal("cats");
    const out = prompt`Write about ${topic}`;

    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].text).toBe("Write about cats");
    expect(calls[0].signal.aborted).toBe(false);

    topic.value = "dogs";
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[0].signal.reason.name).toBe("AbortError");
    expect(calls[1].signal.aborted).toBe(false);

    calls[1].resolve("about dogs");
    expect(await waitFor(out, (v) => v !== undefined)).toBe("about dogs");
    disposePrompt(out);
  });

  test("a slow stale completion never overwrites a newer result", async () => {
    const calls = [];
    // Runner that ignores abort (like a transport without cancellation).
    const prompt = createPrompt(
      (text) =>
        new Promise((resolve) => {
          calls.push({ text, resolve });
        })
    );
    const topic = signal("one");
    const out = prompt`${topic}`;
    await tick();
    topic.value = "two";
    await tick();

    calls[1].resolve("result two");
    await waitFor(out, (v) => v === "result two");

    calls[0].resolve("result one (stale)");
    await tick();
    await tick();
    expect(out.value).toBe("result two");
    disposePrompt(out);
  });

  test("rapid changes only keep the last request alive", async () => {
    const { run, calls } = deferredRunner();
    const prompt = createPrompt(run);
    const n = signal(0);
    const out = prompt`n=${n}`;
    await tick();
    for (let i = 1; i <= 5; i++) n.value = i;
    await tick();
    expect(calls).toHaveLength(6);
    expect(calls.slice(0, 5).every((c) => c.signal.aborted)).toBe(true);
    expect(calls[5].signal.aborted).toBe(false);
    calls[5].resolve("five");
    expect(await waitFor(out, (v) => v === "five")).toBe("five");
    disposePrompt(out);
  });

  test("abort errors are swallowed but real errors are reported", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { run, calls } = deferredRunner();
    const prompt = createPrompt(run);
    const s = signal("a");
    const out = prompt`${s}`;
    await tick();
    s.value = "b";
    await tick();
    expect(errorSpy).not.toHaveBeenCalled();

    calls[1].reject(new Error("boom"));
    await tick();
    expect(errorSpy).toHaveBeenCalledWith("Prompt Error:", expect.any(Error));
    errorSpy.mockRestore();
    disposePrompt(out);
  });

  test("onError option receives non-abort errors with the prompt text", async () => {
    const onError = vi.fn();
    const prompt = createPrompt(
      async () => {
        throw new Error("nope");
      },
      { onError }
    );
    const out = prompt`fail please`;
    await tick();
    await tick();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "fail please");
    disposePrompt(out);
  });

  test("disposePrompt aborts in-flight work and stops reacting", async () => {
    const { run, calls } = deferredRunner();
    const prompt = createPrompt(run);
    const s = signal("x");
    const out = prompt`${s}`;
    await tick();
    expect(disposePrompt(out)).toBe(true);
    expect(calls[0].signal.aborted).toBe(true);
    s.value = "y";
    await tick();
    expect(calls).toHaveLength(1);
    expect(disposePrompt(out)).toBe(false);
  });

  test("abortPrompt cancels the current call but keeps reacting", async () => {
    const { run, calls } = deferredRunner();
    const prompt = createPrompt(run);
    const s = signal("x");
    const out = prompt`${s}`;
    await tick();
    expect(abortPrompt(out)).toBe(true);
    expect(calls[0].signal.aborted).toBe(true);
    s.value = "y";
    await tick();
    expect(calls).toHaveLength(2);
    calls[1].resolve("y!");
    expect(await waitFor(out, (v) => v === "y!")).toBe("y!");
    disposePrompt(out);
  });

  test("runner signal reads do not create extra dependencies", async () => {
    const unrelated = signal(1);
    const run = vi.fn(async (text) => `${text}:${unrelated.value}`);
    const prompt = createPrompt(run);
    const out = prompt`hello`;
    await waitFor(out, (v) => v === "hello:1");
    unrelated.value = 2;
    await tick();
    expect(run).toHaveBeenCalledTimes(1);
    disposePrompt(out);
  });

  test("configuration objects are passed to the runner and stripped from text", async () => {
    const run = vi.fn(async (text, { configuration }) => `${text}|${configuration.debug}`);
    const prompt = createPrompt(run);
    const out = prompt`${new PromptConfiguration({ debug: false })}Hi`;
    expect(await waitFor(out, (v) => v !== undefined)).toBe("Hi|false");
    disposePrompt(out);
  });

  test("createPrompt requires a function", () => {
    expect(() => createPrompt()).toThrow(TypeError);
  });
});

describe("core: prompt chaining", () => {
  test("the output of one prompt feeds the next and re-runs on upstream change", async () => {
    const prompt = createPrompt(async (text) => text.toUpperCase());
    const name = signal("ada");
    const first = prompt`hello ${name}`;
    const second = prompt`echo ${first}`;

    expect(await waitFor(second, (v) => v === "ECHO HELLO ADA")).toBe("ECHO HELLO ADA");
    name.value = "grace";
    expect(await waitFor(second, (v) => v === "ECHO HELLO GRACE")).toBe("ECHO HELLO GRACE");
    disposePrompt(first);
    disposePrompt(second);
  });

  test("works with computed signals as inputs", async () => {
    const prompt = createPrompt(async (text) => `[${text}]`);
    const a = signal(1);
    const b = signal(2);
    const sum = computed(() => a.value + b.value);
    const out = prompt`sum=${sum}`;
    expect(await waitFor(out, (v) => v === "[sum=3]")).toBe("[sum=3]");
    b.value = 10;
    expect(await waitFor(out, (v) => v === "[sum=11]")).toBe("[sum=11]");
    disposePrompt(out);
  });

  test("streaming chunks update the signal progressively", async () => {
    const seen = [];
    const prompt = createPrompt(async (text, { onChunk }) => {
      onChunk("He");
      await tick();
      onChunk("Hello");
      return "Hello!";
    });
    const out = prompt`go`;
    const dispose = effect(() => {
      if (out.value !== undefined) seen.push(out.value);
    });
    await waitFor(out, (v) => v === "Hello!");
    dispose();
    expect(seen).toEqual(["He", "Hello", "Hello!"]);
    disposePrompt(out);
  });
});

describe("ai-sdk adapter", () => {
  function mockModelV2({ delayMs = 0 } = {}) {
    const calls = [];
    return {
      calls,
      model: {
        specificationVersion: "v2",
        provider: "mock",
        modelId: "mock-model",
        supportedUrls: {},
        async doGenerate(options) {
          calls.push(options);
          const text = options.prompt.at(-1).content[0].text;
          if (delayMs) {
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, delayMs);
              options.abortSignal?.addEventListener("abort", () => {
                clearTimeout(t);
                reject(options.abortSignal.reason);
              });
            });
          }
          return {
            content: [
              { type: "reasoning", text: "thinking" },
              { type: "text", text: `ai:${text}` },
            ],
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            warnings: [],
          };
        },
        async doStream(options) {
          calls.push(options);
          const text = options.prompt.at(-1).content[0].text;
          return {
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: "stream-start", warnings: [] });
                controller.enqueue({ type: "text-start", id: "1" });
                for (const word of ["ai", ":", text]) {
                  controller.enqueue({ type: "text-delta", id: "1", delta: word });
                }
                controller.enqueue({ type: "text-end", id: "1" });
                controller.enqueue({ type: "finish", finishReason: "stop", usage: {} });
                controller.close();
              },
            }),
          };
        },
      },
    };
  }

  test("calls LanguageModel.doGenerate directly (no `ai` runtime needed)", async () => {
    const { model, calls } = mockModelV2();
    const cfg = new AISDKPromptConfiguration({
      model,
      system: "be brief",
      temperature: 0.1,
      maxOutputTokens: 50,
    });
    const topic = signal("cats");
    const out = aiSdkPrompt`${cfg}Tell me about ${topic}`;
    expect(await waitFor(out, (v) => v !== undefined)).toBe("ai:Tell me about cats");
    expect(calls[0].prompt[0]).toEqual({ role: "system", content: "be brief" });
    expect(calls[0].temperature).toBe(0.1);
    expect(calls[0].maxOutputTokens).toBe(50);
    expect(calls[0].abortSignal).toBeInstanceOf(AbortSignal);

    topic.value = "dogs";
    expect(await waitFor(out, (v) => v === "ai:Tell me about dogs")).toBe(
      "ai:Tell me about dogs"
    );
    disposePrompt(out);
  });

  test("aborts slow model calls when the signal changes", async () => {
    const { model, calls } = mockModelV2({ delayMs: 50 });
    const cfg = new AISDKPromptConfiguration({ model });
    const topic = signal("a");
    const out = aiSdkPrompt`${cfg}${topic}`;
    await tick();
    topic.value = "b";
    expect(await waitFor(out, (v) => v !== undefined)).toBe("ai:b");
    expect(calls[0].abortSignal.aborted).toBe(true);
    disposePrompt(out);
  });

  test("streams via doStream when stream: true", async () => {
    const { model } = mockModelV2();
    const cfg = new AISDKPromptConfiguration({ model, stream: true });
    const out = aiSdkPrompt`${cfg}hi`;
    expect(await waitFor(out, (v) => v === "ai:hi")).toBe("ai:hi");
    disposePrompt(out);
  });

  test("supports v1 models (text result, textDelta parts, maxTokens)", async () => {
    const calls = [];
    const model = {
      specificationVersion: "v1",
      async doGenerate(options) {
        calls.push(options);
        return { text: `v1:${options.prompt.at(-1).content[0].text}` };
      },
    };
    const text = await runAISDK(
      new AISDKPromptConfiguration({ model, maxOutputTokens: 9 }),
      "yo",
      { signal: new AbortController().signal }
    );
    expect(text).toBe("v1:yo");
    expect(calls[0].maxTokens).toBe(9);
    expect(calls[0].mode).toEqual({ type: "regular" });
  });

  test("uses injected generateText / streamText from `ai` when provided", async () => {
    const generateText = vi.fn(async ({ prompt, abortSignal, model }) => {
      expect(abortSignal).toBeInstanceOf(AbortSignal);
      return { text: `gen(${model}):${prompt}` };
    });
    const out = aiSdkPrompt`${new AISDKPromptConfiguration({
      model: "openai/gpt-5-mini",
      generateText,
    })}hello`;
    expect(await waitFor(out, (v) => v !== undefined)).toBe("gen(openai/gpt-5-mini):hello");
    disposePrompt(out);

    async function* textStream() {
      yield "a";
      yield "b";
    }
    const streamText = vi.fn(() => ({ textStream: textStream() }));
    const streamed = aiSdkPrompt`${new AISDKPromptConfiguration({
      model: "x",
      streamText,
      stream: true,
    })}s`;
    expect(await waitFor(streamed, (v) => v === "ab")).toBe("ab");
    disposePrompt(streamed);
  });

  test("throws clear errors for missing config / unusable models", async () => {
    expect(() => aiSdkPrompt`hi`).toThrow(/No configuration provided/);
    await expect(
      runAISDK(new AISDKPromptConfiguration({ model: "gateway/id" }), "x", {})
    ).rejects.toThrow(/needs the AI SDK/);
    await expect(
      runAISDK(new AISDKPromptConfiguration({ model: {} }), "x", {})
    ).rejects.toThrow(/needs a LanguageModel/);
  });

  test("surfaces stream error parts", async () => {
    const model = {
      specificationVersion: "v2",
      async doStream() {
        return {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: "error", error: new Error("rate limited") });
              c.close();
            },
          }),
        };
      },
    };
    await expect(
      runAISDK(new AISDKPromptConfiguration({ model, stream: true }), "x", {})
    ).rejects.toThrow("rate limited");
  });
});

describe("chrome built-in AI adapter", () => {
  const original = { LanguageModel: globalThis.LanguageModel, ai: globalThis.ai };
  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });

  function mockSession(impl = {}) {
    return {
      destroyed: false,
      prompt: async (text) => `chrome:${text}`,
      destroy() {
        this.destroyed = true;
      },
      ...impl,
    };
  }

  test("prefers self.LanguageModel over legacy self.ai.languageModel", () => {
    globalThis.LanguageModel = { create() {}, availability() {} };
    globalThis.ai = { languageModel: { create() {} } };
    expect(getLanguageModelAPI().legacy).toBe(false);
    delete globalThis.LanguageModel;
    expect(getLanguageModelAPI().legacy).toBe(true);
    delete globalThis.ai;
    expect(getLanguageModelAPI()).toBeNull();
    expect(() => chromePrompt`x`).toThrow(/Prompt API/);
  });

  test("falls back to legacy self.ai.languageModel with capabilities()", async () => {
    delete globalThis.LanguageModel;
    const created = [];
    globalThis.ai = {
      languageModel: {
        capabilities: async () => ({
          available: "readily",
          defaultTopK: 3,
          defaultTemperature: 0.7,
        }),
        create: async (opts) => {
          created.push(opts);
          return mockSession();
        },
      },
    };
    const out = chromePrompt`legacy hello`;
    expect(await waitFor(out, (v) => v !== undefined)).toBe("chrome:legacy hello");
    expect(created[0]).toMatchObject({ topK: 3, temperature: 0.7 });
    disposePrompt(out);
  });

  test("passes AbortSignal to create()/prompt() and aborts stale prompts", async () => {
    const sessions = [];
    const promptCalls = [];
    globalThis.LanguageModel = {
      availability: async () => "available",
      create: async (opts) => {
        const session = mockSession({
          prompt: (text, options) => {
            promptCalls.push({ text, options });
            return new Promise((resolve, reject) => {
              const t = setTimeout(() => resolve(`chrome:${text}`), 30);
              options.signal.addEventListener("abort", () => {
                clearTimeout(t);
                reject(new DOMException("aborted", "AbortError"));
              });
            });
          },
        });
        session.createOptions = opts;
        sessions.push(session);
        return session;
      },
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const q = signal("first");
    const out = chromePrompt`${q}`;
    await new Promise((r) => setTimeout(r, 5));
    q.value = "second";
    expect(await waitFor(out, (v) => v !== undefined)).toBe("chrome:second");
    expect(promptCalls[0].options.signal.aborted).toBe(true);
    expect(sessions.every((s) => s.destroyed)).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    disposePrompt(out);
  });

  test("streams with promptStreaming() and passes responseConstraint", async () => {
    let promptOptions;
    globalThis.LanguageModel = {
      availability: async () => "available",
      create: async () =>
        mockSession({
          promptStreaming: (text, options) => {
            promptOptions = options;
            return new ReadableStream({
              start(c) {
                c.enqueue("Hel");
                c.enqueue("lo");
                c.close();
              },
            });
          },
        }),
    };
    const schema = { type: "string" };
    const cfg = new ChromePromptConfiguration({ stream: true, responseConstraint: schema });
    const out = chromePrompt`${cfg}hi`;
    expect(await waitFor(out, (v) => v === "Hello")).toBe("Hello");
    expect(promptOptions.responseConstraint).toBe(schema);
    disposePrompt(out);
  });

  test("reports unavailable / downloadable states and honours allowDownload", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    globalThis.LanguageModel = {
      availability: async () => "unavailable",
      create: async () => mockSession(),
    };
    const a = chromePrompt`x`;
    await tick();
    await tick();
    expect(errorSpy.mock.calls[0][1].message).toMatch(/not available/);
    disposePrompt(a);

    globalThis.LanguageModel.availability = async () => "downloadable";
    const b = chromePrompt`y`;
    await tick();
    await tick();
    expect(errorSpy.mock.calls[1][1].message).toMatch(/download the model/);
    disposePrompt(b);

    const c = chromePrompt`${new ChromePromptConfiguration({ allowDownload: true })}z`;
    expect(await waitFor(c, (v) => v !== undefined)).toBe("chrome:z");
    disposePrompt(c);
    errorSpy.mockRestore();
  });
});
