import OpenAI from "openai";
import { signal, effect } from "@preact/signals-core";
import { PromptConfiguration, isConfiguration } from "./configuration.js";
import { accumulate } from "./utils/accumulate.js";

class OpenAIPromptConfiguration extends PromptConfiguration {
  #temperature;
  #topP;
  #topK;
  #maxOutputTokens;
  #key;
  #model;
  #baseURL;
  #dangerouslyAllowBrowser = false;

  constructor({
    temperature,
    topP,
    topK,
    maxOutputTokens,
    key,
    model,
    baseURL,
    dangerouslyAllowBrowser = false,
    debug = false,
  } = {}) {
    super({ debug });
    this.#temperature = temperature;
    this.#topP = topP;
    this.#topK = topK;
    this.#maxOutputTokens = maxOutputTokens;
    this.#key = key;
    this.#model = model;
    this.#baseURL = baseURL;
    this.#dangerouslyAllowBrowser = dangerouslyAllowBrowser;
  }

  get baseURL() {
    return this.#baseURL;
  }

  set baseURL(value) {
    this.#baseURL = value;
  }

  get dangerouslyAllowBrowser() {
    return this.#dangerouslyAllowBrowser;
  }

  set dangerouslyAllowBrowser(value) {
    this.#dangerouslyAllowBrowser = value;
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
  const accumulated = accumulate(strings, values, OpenAIPromptConfiguration);

  let configuration;

  for (let value of values) {
    // extract configuration
    if (isConfiguration(value)) {
      configuration = value;
    }
  }

  if (configuration == null) {
    throw new Error(
      "No configuration provided. You will need at least an environment key"
    );
  }

  if (!configuration.key) {
    throw new Error(
      "No environment key provided. You will need at least an environment key"
    );
  }

  const clientOptions = {
    apiKey: configuration.key,
    dangerouslyAllowBrowser: configuration.dangerouslyAllowBrowser || false,
  };
  if (configuration.baseURL) {
    clientOptions.baseURL = configuration.baseURL;
  }

  const genAI = new OpenAI(clientOptions);
  const debug = configuration?.debug || false;

  effect(() => {
    const promptText = accumulated.value;
    const requestParams = {
      messages: [{ role: "user", content: promptText }],
      model: configuration.model || "gpt-4o-mini",
    };
    if (configuration.temperature !== undefined) {
      requestParams.temperature = configuration.temperature;
    }
    if (configuration.topP !== undefined) {
      requestParams.top_p = configuration.topP;
    }
    if (configuration.maxOutputTokens !== undefined) {
      requestParams.max_completion_tokens = configuration.maxOutputTokens;
    }

    genAI.chat.completions
      .create(requestParams)
      .then((chatCompletion) => {
        debug && console.log("Prompt:", promptText);
        debug && console.log("Response:", chatCompletion);
        returnSignal.value = chatCompletion.choices[0]?.message?.content;
      })
      .catch((error) => {
        console.error("Prompt Error:", error);
      });
  });

  return returnSignal;
}

export { prompt, OpenAIPromptConfiguration };
