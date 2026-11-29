import { GoogleGenAI } from "@google/genai";
import { PromptConfiguration } from "./configuration.js";
import { createReactivePrompt, findConfiguration } from "./core.js";

class GeminiPromptConfiguration extends PromptConfiguration {
  #temperature;
  #topP;
  #topK;
  #maxOutputTokens;
  #key;
  #model;
  #baseURL;

  constructor({
    temperature,
    topP,
    topK,
    maxOutputTokens,
    key,
    model,
    baseURL,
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
  }

  get baseURL() {
    return this.#baseURL;
  }

  set baseURL(value) {
    this.#baseURL = value;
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

  const clientOptions = { apiKey: configuration.key };
  if (configuration.baseURL) {
    clientOptions.httpOptions = { baseUrl: configuration.baseURL };
  }

  const ai = new GoogleGenAI(clientOptions);

  return createReactivePrompt(strings, values, {
    configurationClass: GeminiPromptConfiguration,
    run: async (promptText, { signal }) => {
      const requestConfig = { abortSignal: signal };
      if (configuration.temperature !== undefined) {
        requestConfig.temperature = configuration.temperature;
      }
      if (configuration.topP !== undefined) {
        requestConfig.topP = configuration.topP;
      }
      if (configuration.topK !== undefined) {
        requestConfig.topK = configuration.topK;
      }
      if (configuration.maxOutputTokens !== undefined) {
        requestConfig.maxOutputTokens = configuration.maxOutputTokens;
      }

      const response = await ai.models.generateContent({
        model: configuration.model || "gemini-3-flash-preview",
        contents: promptText,
        config: requestConfig,
      });
      return response.text;
    },
  });
}

export { prompt, GeminiPromptConfiguration };
