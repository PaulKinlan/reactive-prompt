import { Ollama } from "ollama/browser";
import { PromptConfiguration } from "./configuration.js";
import { createReactivePrompt, findConfiguration } from "./core.js";

class OllamaPromptConfiguration extends PromptConfiguration {
  #temperature;
  #topP;
  #topK;
  #maxOutputTokens;
  #key;
  #model;
  #host;

  constructor({
    temperature,
    topP,
    topK,
    maxOutputTokens,
    key,
    model,
    host,
    debug = false,
  } = {}) {
    super({ debug });
    this.#temperature = temperature;
    this.#topP = topP;
    this.#topK = topK;
    this.#maxOutputTokens = maxOutputTokens;
    this.#key = key;
    this.#model = model;
    this.#host = host;
  }

  get host() {
    return this.#host;
  }

  set host(value) {
    this.#host = value;
  }

  get key() {
    return this.#key;
  }

  set key(value) {
    this.#key = value;
  }

  get maxOutputTokens() {
    return this.#maxOutputTokens;
  }

  set maxOutputTokens(value) {
    this.#maxOutputTokens = value;
  }

  get model() {
    return this.#model;
  }

  set model(value) {
    this.#model = value;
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
}

// A prompt template builder
function prompt(strings, ...values) {
  const configuration = findConfiguration(values);
  const host = configuration?.host;
  const model = configuration?.model || "llama3.2";

  return createReactivePrompt(strings, values, {
    configurationClass: OllamaPromptConfiguration,
    run: async (promptText, { signal }) => {
      const options = {};
      if (configuration?.temperature !== undefined) {
        options.temperature = configuration.temperature;
      }
      if (configuration?.topP !== undefined) {
        options.top_p = configuration.topP;
      }
      if (configuration?.topK !== undefined) {
        options.top_k = configuration.topK;
      }
      if (configuration?.maxOutputTokens !== undefined) {
        options.num_predict = configuration.maxOutputTokens;
      }

      const requestParams = {
        prompt: promptText,
        model,
      };
      if (Object.keys(options).length > 0) {
        requestParams.options = options;
      }

      // The ollama client has no per-request AbortSignal for non-streaming
      // calls, so scope one to this request via a fetch wrapper.
      const ollama = new Ollama({
        host,
        fetch: (input, init = {}) =>
          globalThis.fetch(input, {
            ...init,
            signal: init.signal
              ? AbortSignal.any([init.signal, signal])
              : signal,
          }),
      });
      const response = await ollama.generate(requestParams);
      return response.response;
    },
  });
}

export { prompt, OllamaPromptConfiguration };
