import { PromptConfiguration } from "./configuration.js";
import { createReactivePrompt, findConfiguration } from "./core.js";

class ChromePromptConfiguration extends PromptConfiguration {
  #temperature;
  #topK;
  #stream;
  #allowDownload;
  #initialPrompts;
  #expectedInputs;
  #expectedOutputs;
  #responseConstraint;
  #monitor;

  constructor({
    temperature,
    topK,
    stream = false,
    allowDownload = false,
    initialPrompts,
    expectedInputs,
    expectedOutputs,
    responseConstraint,
    monitor,
    debug = false,
  } = {}) {
    super({ debug });

    this.#temperature = temperature;
    this.#topK = topK;
    this.#stream = stream;
    this.#allowDownload = allowDownload;
    this.#initialPrompts = initialPrompts;
    this.#expectedInputs = expectedInputs;
    this.#expectedOutputs = expectedOutputs;
    this.#responseConstraint = responseConstraint;
    this.#monitor = monitor;
  }

  get temperature() {
    return this.#temperature;
  }

  set temperature(value) {
    this.#temperature = value;
  }

  get topK() {
    return this.#topK;
  }

  set topK(value) {
    this.#topK = value;
  }

  /** Stream partial output into the signal via `promptStreaming()`. */
  get stream() {
    return this.#stream;
  }

  set stream(value) {
    this.#stream = value;
  }

  /**
   * Allow `create()` to trigger the on-device model download when
   * availability is "downloadable" / "downloading" (requires user activation).
   */
  get allowDownload() {
    return this.#allowDownload;
  }

  set allowDownload(value) {
    this.#allowDownload = value;
  }

  get initialPrompts() {
    return this.#initialPrompts;
  }

  set initialPrompts(value) {
    this.#initialPrompts = value;
  }

  get expectedInputs() {
    return this.#expectedInputs;
  }

  set expectedInputs(value) {
    this.#expectedInputs = value;
  }

  get expectedOutputs() {
    return this.#expectedOutputs;
  }

  set expectedOutputs(value) {
    this.#expectedOutputs = value;
  }

  /** JSON Schema / RegExp passed to `session.prompt(..., { responseConstraint })`. */
  get responseConstraint() {
    return this.#responseConstraint;
  }

  set responseConstraint(value) {
    this.#responseConstraint = value;
  }

  get monitor() {
    return this.#monitor;
  }

  set monitor(value) {
    this.#monitor = value;
  }
}

const NOT_ENABLED_MESSAGE = `The 'Prompt API' is not enabled in your browser.

    Please use Chrome 138+ (or enable the following features on older builds):
    + chrome://flags/#prompt-api-for-gemini-nano-multimodal-input
    + chrome://flags/#optimization-guide-on-device-model
    `;

/**
 * Resolves the Chrome Built-in AI Prompt API.
 *
 * Prefers the current `self.LanguageModel` global and falls back to the
 * legacy origin-trial shape `self.ai.languageModel`.
 *
 * @returns {{ api: any, legacy: boolean } | null}
 */
function getLanguageModelAPI(scope = globalThis) {
  if (scope.LanguageModel && typeof scope.LanguageModel.create === "function") {
    return { api: scope.LanguageModel, legacy: false };
  }
  const legacy = scope.ai?.languageModel;
  if (legacy && typeof legacy.create === "function") {
    return { api: legacy, legacy: true };
  }
  return null;
}

const LEGACY_AVAILABILITY = {
  readily: "available",
  "after-download": "downloadable",
  no: "unavailable",
};

/**
 * Normalizes availability + default params across the current and legacy APIs.
 * Returns { availability: "available" | "downloadable" | "downloading" | "unavailable", params }.
 */
async function checkAvailability({ api, legacy }, availabilityOptions) {
  if (legacy) {
    const capabilities =
      typeof api.capabilities === "function" ? await api.capabilities() : {};
    return {
      availability:
        LEGACY_AVAILABILITY[capabilities?.available] ??
        capabilities?.available ??
        "unavailable",
      params: {
        defaultTopK: capabilities?.defaultTopK,
        defaultTemperature: capabilities?.defaultTemperature,
      },
    };
  }

  let availability = await api.availability(availabilityOptions);
  // Very early builds returned the legacy enum values.
  availability = LEGACY_AVAILABILITY[availability] ?? availability;

  let params;
  if (typeof api.params === "function") {
    try {
      params = await api.params();
    } catch (error) {
      console.warn("Unable to retrieve model parameters:", error);
    }
  }
  return { availability, params };
}

async function* readChunks(stream) {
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

// A prompt template builder
function prompt(strings, ...values) {
  const resolved = getLanguageModelAPI();
  if (resolved == null) {
    throw new Error(NOT_ENABLED_MESSAGE);
  }

  const configuration = findConfiguration(values);
  const debug = configuration?.debug || false;

  const availabilityOptions = {};
  if (configuration?.expectedInputs) {
    availabilityOptions.expectedInputs = configuration.expectedInputs;
  }
  if (configuration?.expectedOutputs) {
    availabilityOptions.expectedOutputs = configuration.expectedOutputs;
  }

  // Check availability once per prompt; every re-run reuses the result.
  let ready;
  const ensureReady = () => {
    ready ??= checkAvailability(resolved, availabilityOptions).then(
      ({ availability, params }) => {
        debug && console.log("Prompt API availability:", availability);
        if (availability === "unavailable" || availability === "no") {
          throw new Error(
            `The 'Prompt API' is not available and not able to run in your browser.`
          );
        }
        if (
          (availability === "downloadable" || availability === "downloading") &&
          !configuration?.allowDownload
        ) {
          throw new Error(
            `The 'Prompt API' is able to run in your browser but you need to download the model first. Pass \`allowDownload: true\` in ChromePromptConfiguration (create() must then be called after a user gesture) or check chrome://on-device-internals`
          );
        }
        return params;
      }
    );
    // Don't cache failures: a later signal change retries (e.g. after the
    // model finished downloading).
    ready.catch(() => {
      ready = undefined;
    });
    return ready;
  };

  return createReactivePrompt(strings, values, {
    configurationClass: ChromePromptConfiguration,
    run: async (promptText, { signal, onChunk }) => {
      const params = await ensureReady();
      signal.throwIfAborted();

      const createOptions = {};
      if (configuration?.topK !== undefined) {
        createOptions.topK = configuration.topK;
      } else if (params?.defaultTopK !== undefined) {
        createOptions.topK = params.defaultTopK || 1;
      }

      if (configuration?.temperature !== undefined) {
        createOptions.temperature = configuration.temperature;
      } else if (params?.defaultTemperature !== undefined) {
        createOptions.temperature = params.defaultTemperature;
      }

      if (configuration?.initialPrompts) {
        createOptions.initialPrompts = configuration.initialPrompts;
      }
      if (!resolved.legacy) {
        Object.assign(createOptions, availabilityOptions);
        if (configuration?.monitor) {
          createOptions.monitor = configuration.monitor;
        }
      }
      createOptions.signal = signal;

      const session = await resolved.api.create(createOptions);
      try {
        const promptOptions = { signal };
        if (configuration?.responseConstraint) {
          promptOptions.responseConstraint = configuration.responseConstraint;
        }

        if (
          configuration?.stream &&
          !resolved.legacy &&
          typeof session.promptStreaming === "function"
        ) {
          let text = "";
          for await (const chunk of readChunks(
            session.promptStreaming(promptText, promptOptions)
          )) {
            text += chunk;
            onChunk(text);
          }
          return text;
        }

        return await session.prompt(promptText, promptOptions);
      } finally {
        session.destroy?.();
      }
    },
  });
}

export {
  prompt,
  ChromePromptConfiguration,
  getLanguageModelAPI,
  checkAvailability,
};
