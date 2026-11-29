import { Ollama } from "ollama/browser";
import { signal, effect } from "@preact/signals-core";
import { PromptConfiguration, isConfiguration } from "./configuration.js";
import { accumulate } from "./utils/accumulate.js";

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
  const returnSignal = signal();
  const accumulated = accumulate(strings, values, OllamaPromptConfiguration);

  let configuration;

  for (let value of values) {
    // extract configuration
    if (isConfiguration(value)) {
      configuration = value;
    }
  }

  const debug = configuration?.debug || false;
  const host = configuration?.host;
  const model = configuration?.model || "llama3.2";

  const ollama = new Ollama({ host });

  effect(() => {
    const promptText = accumulated.value;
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

    ollama
      .generate(requestParams)
      .then((chatCompletion) => {
        debug && console.log("Prompt:", promptText);
        debug && console.log("Response:", chatCompletion);
        returnSignal.value = chatCompletion.response;
      })
      .catch((error) => {
        console.error("Prompt Error:", error);
      });
  });

  return returnSignal;
}

export { prompt, OllamaPromptConfiguration };
