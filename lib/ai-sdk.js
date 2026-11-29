import { PromptConfiguration } from "./configuration.js";
import { createReactivePrompt, findConfiguration } from "./core.js";

/**
 * Configuration for the Vercel AI SDK adapter.
 *
 * Nothing from the `ai` package is imported here, so `/chrome` (or any other
 * entrypoint) users never pay for it. You either:
 *
 *  - pass an AI SDK `LanguageModel` instance (e.g. `openai("gpt-4.1-mini")`,
 *    `google("gemini-2.5-flash")`, a custom provider, or a mock) and the
 *    adapter calls the model's `doGenerate` / `doStream` directly, or
 *  - also pass the `generateText` / `streamText` functions from `ai` to get the
 *    full AI SDK pipeline (retries, telemetry, middleware, gateway string ids).
 */
class AISDKPromptConfiguration extends PromptConfiguration {
  #model;
  #generateText;
  #streamText;
  #stream;
  #system;
  #temperature;
  #topP;
  #topK;
  #maxOutputTokens;
  #providerOptions;

  constructor({
    model,
    generateText,
    streamText,
    stream = false,
    system,
    temperature,
    topP,
    topK,
    maxOutputTokens,
    providerOptions,
    debug = false,
  } = {}) {
    super({ debug });
    this.#model = model;
    this.#generateText = generateText;
    this.#streamText = streamText;
    this.#stream = stream;
    this.#system = system;
    this.#temperature = temperature;
    this.#topP = topP;
    this.#topK = topK;
    this.#maxOutputTokens = maxOutputTokens;
    this.#providerOptions = providerOptions;
  }

  get model() {
    return this.#model;
  }
  set model(value) {
    this.#model = value;
  }
  get generateText() {
    return this.#generateText;
  }
  set generateText(value) {
    this.#generateText = value;
  }
  get streamText() {
    return this.#streamText;
  }
  set streamText(value) {
    this.#streamText = value;
  }
  get stream() {
    return this.#stream;
  }
  set stream(value) {
    this.#stream = value;
  }
  get system() {
    return this.#system;
  }
  set system(value) {
    this.#system = value;
  }
  get temperature() {
    return this.#temperature;
  }
  set temperature(value) {
    this.#temperature = value;
  }
  get topP() {
    return this.#topP;
  }
  set topP(value) {
    this.#topP = value;
  }
  get topK() {
    return this.#topK;
  }
  set topK(value) {
    this.#topK = value;
  }
  get maxOutputTokens() {
    return this.#maxOutputTokens;
  }
  set maxOutputTokens(value) {
    this.#maxOutputTokens = value;
  }
  get providerOptions() {
    return this.#providerOptions;
  }
  set providerOptions(value) {
    this.#providerOptions = value;
  }
}

function settingsFrom(configuration) {
  const settings = {};
  for (const key of ["temperature", "topP", "topK", "maxOutputTokens", "providerOptions"]) {
    if (configuration[key] !== undefined) settings[key] = configuration[key];
  }
  return settings;
}

/**
 * Builds the call options for a `LanguageModel` spec object (v1, v2 or v3).
 */
function buildCallOptions(model, configuration, promptText, abortSignal) {
  const settings = settingsFrom(configuration);
  const messages = [];
  if (configuration.system) {
    messages.push({ role: "system", content: configuration.system });
  }
  messages.push({ role: "user", content: [{ type: "text", text: promptText }] });

  if (model.specificationVersion === "v1") {
    const { maxOutputTokens, providerOptions, ...rest } = settings;
    return {
      inputFormat: "prompt",
      mode: { type: "regular" },
      prompt: messages,
      abortSignal,
      ...rest,
      ...(maxOutputTokens !== undefined ? { maxTokens: maxOutputTokens } : {}),
      ...(providerOptions !== undefined ? { providerMetadata: providerOptions } : {}),
    };
  }
  return { prompt: messages, abortSignal, ...settings };
}

function textFromGenerateResult(result) {
  if (Array.isArray(result?.content)) {
    return result.content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
  }
  return result?.text;
}

async function* iterate(stream) {
  if (stream?.[Symbol.asyncIterator]) {
    yield* stream;
    return;
  }
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

function isLanguageModelSpec(model) {
  return (
    model != null &&
    typeof model === "object" &&
    (typeof model.doGenerate === "function" || typeof model.doStream === "function")
  );
}

/**
 * Runs a single AI SDK generation. Exported so other libraries (e.g. `f`) can
 * reuse the adapter as a plain `generate(prompt, { signal })` runner.
 */
async function runAISDK(configuration, promptText, { signal, onChunk = () => {} } = {}) {
  const { model } = configuration;
  const settings = settingsFrom(configuration);
  const common = {
    model,
    prompt: promptText,
    abortSignal: signal,
    ...(configuration.system ? { system: configuration.system } : {}),
    ...settings,
  };

  if (configuration.stream) {
    let text = "";
    if (typeof configuration.streamText === "function") {
      const result = configuration.streamText(common);
      for await (const delta of iterate(result.textStream)) {
        text += delta;
        onChunk(text);
      }
      return text;
    }
    if (isLanguageModelSpec(model) && typeof model.doStream === "function") {
      const { stream } = await model.doStream(
        buildCallOptions(model, configuration, promptText, signal)
      );
      for await (const part of iterate(stream)) {
        if (part.type === "text-delta") {
          text += part.delta ?? part.textDelta ?? "";
          onChunk(text);
        } else if (part.type === "error") {
          throw part.error instanceof Error ? part.error : new Error(String(part.error));
        }
      }
      return text;
    }
  }

  if (typeof configuration.generateText === "function") {
    const result = await configuration.generateText(common);
    return result.text;
  }

  if (isLanguageModelSpec(model) && typeof model.doGenerate === "function") {
    const result = await model.doGenerate(
      buildCallOptions(model, configuration, promptText, signal)
    );
    return textFromGenerateResult(result);
  }

  throw new Error(
    typeof model === "string"
      ? `Model id "${model}" needs the AI SDK: pass \`generateText\` (and optionally \`streamText\`) from "ai" in AISDKPromptConfiguration.`
      : "AISDKPromptConfiguration needs a LanguageModel (with doGenerate/doStream) or a `generateText` function."
  );
}

// A prompt template builder
function prompt(strings, ...values) {
  const configuration = findConfiguration(values);

  if (configuration == null || configuration.model == null) {
    throw new Error(
      "No configuration provided. Pass `new AISDKPromptConfiguration({ model })` in the template."
    );
  }

  return createReactivePrompt(strings, values, {
    configurationClass: AISDKPromptConfiguration,
    run: (promptText, context) => runAISDK(configuration, promptText, context),
  });
}

export { prompt, AISDKPromptConfiguration, runAISDK };
