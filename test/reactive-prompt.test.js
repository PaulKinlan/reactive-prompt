import { test } from "vitest";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { signal, computed, effect } from "@preact/signals-core";
import { build as viteBuild } from "vite";

import {
  PromptConfiguration,
  isConfiguration,
  isSignal,
  chromePrompt,
  ChromePromptConfiguration,
  claudePrompt,
  ClaudePromptConfiguration,
  geminiPrompt,
  GeminiPromptConfiguration,
  openAIPrompt,
  OpenAIPromptConfiguration,
  ollamaPrompt,
  OllamaPromptConfiguration,
} from "../lib/index.js";
import { accumulate } from "../lib/utils/accumulate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

async function waitForSignalValue(sig, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      dispose();
      reject(
        new Error(
          `Timed out waiting for signal value (last value: ${JSON.stringify(sig.value)})`
        )
      );
    }, timeoutMs);

    const dispose = effect(() => {
      const val = sig.value;
      if (predicate(val)) {
        clearTimeout(timer);
        queueMicrotask(() => dispose());
        resolve(val);
      }
    });
  });
}

async function withMockHttpServer(handler, fn) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;
    const record = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: parsedBody,
    };
    requests.push(record);
    handler(record, res);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseURL = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseURL, requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("isSignal identifies Preact signals and safely returns false for primitives and plain objects", () => {
  const s = signal("hello");
  const c = computed(() => `${s.value}!`);
  assert.equal(isSignal(s), true);
  assert.equal(isSignal(c), true);

  for (const nonSignal of [
    null,
    undefined,
    "",
    "hello",
    0,
    42,
    true,
    false,
    Symbol("x"),
    {},
    { brand: Symbol("other") },
    [],
  ]) {
    assert.equal(isSignal(nonSignal), false);
  }
});

test("PromptConfiguration getters/setters and isConfiguration work safely", () => {
  const defaultCfg = new PromptConfiguration();
  assert.equal(defaultCfg.debug, false);
  assert.equal(defaultCfg.type, Symbol.for("prompt-configuration"));
  defaultCfg.debug = true;
  assert.equal(defaultCfg.debug, true);

  assert.equal(isConfiguration(defaultCfg), true);
  assert.equal(isConfiguration(new ChromePromptConfiguration()), true);
  assert.equal(isConfiguration(new ClaudePromptConfiguration()), true);
  assert.equal(isConfiguration(new GeminiPromptConfiguration()), true);
  assert.equal(isConfiguration(new OpenAIPromptConfiguration()), true);
  assert.equal(isConfiguration(new OllamaPromptConfiguration()), true);
  assert.equal(
    isConfiguration({ type: Symbol.for("prompt-configuration") }),
    true
  );

  for (const nonCfg of [null, undefined, 123, "str", {}, { type: Symbol("x") }]) {
    assert.equal(isConfiguration(nonCfg), false);
  }
});

test("accumulate interpolates signals and primitives while stripping configuration objects", () => {
  const name = signal("Paul");
  const count = 3;
  const cfg = new OpenAIPromptConfiguration({ key: "k" });

  const acc = accumulate(
    ["", "Hello ", ", repeat ", " times", ""],
    [cfg, name, count, new PromptConfiguration()],
    OpenAIPromptConfiguration
  );
  assert.equal(acc.value, "Hello Paul, repeat 3 times");

  name.value = "Serene";
  assert.equal(acc.value, "Hello Serene, repeat 3 times");
});

test("provider prompts throw clear errors when configuration or API key is missing", () => {
  assert.throws(() => claudePrompt`hi`, /No configuration provided/);
  assert.throws(
    () => claudePrompt`${new ClaudePromptConfiguration()}hi`,
    /No environment key provided/
  );
  assert.throws(() => openAIPrompt`hi`, /No configuration provided/);
  assert.throws(
    () => openAIPrompt`${new OpenAIPromptConfiguration()}hi`,
    /No environment key provided/
  );
  assert.throws(() => geminiPrompt`hi`, /No configuration provided/);
  assert.throws(
    () => geminiPrompt`${new GeminiPromptConfiguration()}hi`,
    /No environment key provided/
  );
});

test("claudePrompt works end-to-end with @anthropic-ai/sdk and reacts to signal updates", async () => {
  await withMockHttpServer(
    (req, res) => {
      const userText = req.body.messages[0].content;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: req.body.model,
          content: [{ type: "text", text: `claude:${userText}` }],
          stop_reason: "end_turn",
          usage: { input_tokens: 5, output_tokens: 5 },
        })
      );
    },
    async (baseURL, requests) => {
      const name = signal("Paul");
      const cfg = new ClaudePromptConfiguration({
        key: "sk-ant-test",
        model: "claude-sonnet-4-6",
        temperature: 0.4,
        maxOutputTokens: 128,
        baseURL,
        dangerouslyAllowBrowser: true,
      });
      assert.equal(cfg.dangerouslyAllowBrowser, true);

      const response = claudePrompt`${cfg}Hello ${name}`;
      const first = await waitForSignalValue(response, (v) => v === "claude:Hello Paul");
      assert.equal(first, "claude:Hello Paul");

      name.value = "Serene";
      const second = await waitForSignalValue(response, (v) => v === "claude:Hello Serene");
      assert.equal(second, "claude:Hello Serene");

      assert.equal(requests.length, 2);
      assert.equal(requests[0].body.temperature, 0.4);
      assert.equal(requests[0].body.max_tokens, 128);
    }
  );
});

test("openAIPrompt works end-to-end with openai SDK and reacts to signal updates", async () => {
  await withMockHttpServer(
    (req, res) => {
      const userText = req.body.messages[0].content;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl_1",
          object: "chat.completion",
          created: 1700000000,
          model: req.body.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `openai:${userText}` },
              finish_reason: "stop",
            },
          ],
        })
      );
    },
    async (baseURL, requests) => {
      const name = signal("Paul");
      const cfg = new OpenAIPromptConfiguration({
        key: "sk-openai-test",
        model: "gpt-4o-mini",
        temperature: 0.2,
        maxOutputTokens: 64,
        baseURL,
      });

      const response = openAIPrompt`${cfg}Hi ${name}`;
      assert.equal(
        await waitForSignalValue(response, (v) => v === "openai:Hi Paul"),
        "openai:Hi Paul"
      );

      name.value = "Serene";
      assert.equal(
        await waitForSignalValue(response, (v) => v === "openai:Hi Serene"),
        "openai:Hi Serene"
      );

      assert.equal(requests.length, 2);
      assert.equal(requests[0].body.temperature, 0.2);
      assert.equal(requests[0].body.max_completion_tokens, 64);
    }
  );
});

test("geminiPrompt works end-to-end with @google/genai SDK and reacts to signal updates", async () => {
  await withMockHttpServer(
    (req, res) => {
      const text = req.body.contents[0].parts[0].text;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ text: `gemini:${text}` }],
              },
            },
          ],
        })
      );
    },
    async (baseURL, requests) => {
      const name = signal("Paul");
      const cfg = new GeminiPromptConfiguration({
        key: "gemini-test-key",
        model: "gemini-3-flash-preview",
        temperature: 0.5,
        topK: 10,
        baseURL,
      });

      const response = geminiPrompt`${cfg}Greet ${name}`;
      assert.equal(
        await waitForSignalValue(response, (v) => v === "gemini:Greet Paul"),
        "gemini:Greet Paul"
      );

      name.value = "Serene";
      assert.equal(
        await waitForSignalValue(response, (v) => v === "gemini:Greet Serene"),
        "gemini:Greet Serene"
      );

      assert.equal(requests.length, 2);
      assert.equal(requests[0].body.generationConfig.temperature, 0.5);
      assert.equal(requests[0].body.generationConfig.topK, 10);
    }
  );
});

test("ollamaPrompt works end-to-end with ollama/browser SDK and reacts to signal updates", async () => {
  await withMockHttpServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: req.body.model,
          response: `ollama:${req.body.prompt}`,
          done: true,
        })
      );
    },
    async (baseURL, requests) => {
      const name = signal("Paul");
      const cfg = new OllamaPromptConfiguration({
        host: baseURL,
        model: "llama3.2",
        temperature: 0.3,
      });

      const response = ollamaPrompt`${cfg}Say ${name}`;
      assert.equal(
        await waitForSignalValue(response, (v) => v === "ollama:Say Paul"),
        "ollama:Say Paul"
      );

      name.value = "Serene";
      assert.equal(
        await waitForSignalValue(response, (v) => v === "ollama:Say Serene"),
        "ollama:Say Serene"
      );

      assert.equal(requests.length, 2);
      assert.equal(requests[0].body.model, "llama3.2");
      assert.equal(requests[0].body.options.temperature, 0.3);
    }
  );
});

test("chromePrompt interacts with LanguageModel API, destroys sessions, and reacts to updates", async () => {
  const originalLM = globalThis.LanguageModel;
  try {
    delete globalThis.LanguageModel;
    assert.throws(() => chromePrompt`hello`, /Prompt API/);

    const createdOptions = [];
    let destroyCount = 0;
    globalThis.LanguageModel = {
      availability: async () => "available",
      params: async () => ({ defaultTopK: 3, defaultTemperature: 0.8 }),
      create: async (opts) => {
        createdOptions.push(opts);
        return {
          prompt: async (text) => `chrome:${text}`,
          destroy: () => {
            destroyCount++;
          },
        };
      },
    };

    const name = signal("Paul");
    const cfg = new ChromePromptConfiguration({ temperature: 0.6, topK: 8 });
    const response = chromePrompt`${cfg}Hello ${name}`;

    assert.equal(
      await waitForSignalValue(response, (v) => v === "chrome:Hello Paul"),
      "chrome:Hello Paul"
    );
    name.value = "Serene";
    assert.equal(
      await waitForSignalValue(response, (v) => v === "chrome:Hello Serene"),
      "chrome:Hello Serene"
    );

    assert.equal(destroyCount, 2);
    assert.equal(createdOptions[0].topK, 8);
    assert.equal(createdOptions[0].temperature, 0.6);
    assert.ok(createdOptions[0].signal instanceof AbortSignal);
  } finally {
    if (originalLM === undefined) {
      delete globalThis.LanguageModel;
    } else {
      globalThis.LanguageModel = originalLM;
    }
  }
});

test("vite build emits all package.json exports with sourcemaps and loads cleanly", async () => {
  await viteBuild({
    root: repoRoot,
    configFile: path.join(repoRoot, "vite.config.js"),
    logLevel: "silent",
  });

  const pkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")
  );
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    const filePath = path.resolve(repoRoot, target.import);
    assert.ok(
      fs.existsSync(filePath),
      `Export "${subpath}" -> ${target.import} must exist after build`
    );
    assert.ok(
      fs.existsSync(`${filePath}.map`),
      `Sourcemap for "${subpath}" (${target.import}.map) must exist`
    );
    const mod = await import(pathToFileURL(filePath).href);
    if (subpath === "./utils") {
      assert.equal(typeof mod.isSignal, "function");
    } else if (subpath === "./core") {
      assert.equal(typeof mod.createPrompt, "function");
      assert.equal(typeof mod.disposePrompt, "function");
    } else if (subpath === "./ai-sdk") {
      assert.equal(typeof mod.prompt, "function");
      assert.equal(typeof mod.AISDKPromptConfiguration, "function");
      assert.equal(typeof mod.runAISDK, "function");
    } else if (subpath === ".") {
      assert.equal(typeof mod.claudePrompt, "function");
      assert.equal(typeof mod.openAIPrompt, "function");
      assert.equal(typeof mod.geminiPrompt, "function");
      assert.equal(typeof mod.ollamaPrompt, "function");
      assert.equal(typeof mod.chromePrompt, "function");
      assert.equal(typeof mod.aiSdkPrompt, "function");
      assert.equal(typeof mod.createPrompt, "function");
      assert.equal(typeof mod.isSignal, "function");
    } else {
      assert.equal(typeof mod.prompt, "function");
    }
  }
});

test("openAIPrompt aborts the stale HTTP request when the signal changes", async () => {
  const closedEarly = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const userText = body.messages[0].content;
    const delay = userText.includes("slow") ? 500 : 0;
    res.on("close", () => {
      if (!res.writableEnded) closedEarly.push(userText);
    });
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "c",
          object: "chat.completion",
          created: 1,
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: `openai:${userText}` },
              finish_reason: "stop",
            },
          ],
        })
      );
    }, delay);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  try {
    const q = signal("slow question");
    const cfg = new OpenAIPromptConfiguration({ key: "k", baseURL });
    const response = openAIPrompt`${cfg}${q}`;
    await new Promise((r) => setTimeout(r, 50));
    q.value = "fast question";
    assert.equal(
      await waitForSignalValue(response, (v) => v !== undefined),
      "openai:fast question"
    );
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(closedEarly, ["slow question"]);
    await new Promise((r) => setTimeout(r, 550));
    assert.equal(response.value, "openai:fast question");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
