import { signal, effect, untracked } from "@preact/signals-core";
import { isConfiguration } from "./configuration.js";
import { accumulate } from "./utils/accumulate.js";

/**
 * Reason used when an in-flight request is cancelled because one of the
 * prompt's signal dependencies changed (or the prompt was disposed).
 */
class StalePromptError extends Error {
  constructor(message = "Prompt superseded by a newer signal value") {
    super(message);
    this.name = "AbortError";
    this.stale = true;
  }
}

const controls = new WeakMap();

/**
 * Returns the last configuration object found in the template values.
 */
function findConfiguration(values) {
  let configuration;
  for (const value of values) {
    if (isConfiguration(value)) {
      configuration = value;
    }
  }
  return configuration;
}

function isAbortError(error, abortSignal) {
  return (
    abortSignal?.aborted === true ||
    error?.name === "AbortError" ||
    error?.stale === true
  );
}

/**
 * Wires a reactive prompt to a runner.
 *
 * Every time the interpolated prompt text changes:
 *   1. the previous in-flight request is aborted via its AbortSignal,
 *   2. the runner is called with the new text and a fresh AbortSignal,
 *   3. only the result of the *latest* request is written to the returned
 *      signal, so a slow stale completion can never overwrite a newer one.
 *
 * @param {TemplateStringsArray} strings
 * @param {unknown[]} values
 * @param {object} options
 * @param {(promptText: string, context: {
 *   signal: AbortSignal,
 *   configuration: any,
 *   onChunk: (text: string) => void
 * }) => Promise<string | undefined> | string | undefined} options.run
 * @param {Function} [options.configurationClass]
 * @param {Function} [options.onError] receives non-abort errors.
 * @returns {import("@preact/signals-core").Signal<string | undefined>}
 */
function createReactivePrompt(strings, values, options) {
  const { run, configurationClass, onError } = options;
  const returnSignal = signal();
  const configuration = findConfiguration(values);
  const debug = configuration?.debug || false;
  const accumulated = accumulate(strings, values, configurationClass);
  let currentController;

  const dispose = effect(() => {
    const promptText = accumulated.value;
    const controller = new AbortController();
    currentController = controller;
    const isCurrent = () =>
      currentController === controller && !controller.signal.aborted;

    debug && console.log("Prompt:", promptText);

    // Run outside of signal tracking so that the runner cannot accidentally
    // subscribe this effect to signals it reads.
    untracked(() => {
      Promise.resolve()
        .then(() =>
          run(promptText, {
            signal: controller.signal,
            configuration,
            onChunk: (text) => {
              if (isCurrent()) returnSignal.value = text;
            },
          })
        )
        .then((response) => {
          if (!isCurrent()) {
            debug && console.log("Discarding stale response:", response);
            return;
          }
          debug && console.log("Response:", response);
          returnSignal.value = response;
        })
        .catch((error) => {
          if (isAbortError(error, controller.signal)) return;
          if (onError) {
            onError(error, promptText);
          } else {
            console.error("Prompt Error:", error);
          }
        });
    });

    // Cleanup runs before the next execution (signal changed) and on dispose.
    return () => controller.abort(new StalePromptError());
  });

  controls.set(returnSignal, {
    dispose,
    abort: () => currentController?.abort(new StalePromptError("Prompt aborted")),
  });

  return returnSignal;
}

/**
 * Builds a template-tag `prompt` function from a simple runner. Use this to
 * plug in any custom LLM transport while keeping reactive semantics.
 *
 * ```js
 * const prompt = createPrompt(async (text, { signal }) => {
 *   const res = await fetch("/api/generate", { method: "POST", body: text, signal });
 *   return res.text();
 * });
 * const answer = prompt`Summarize ${articleSignal}`;
 * ```
 */
function createPrompt(run, { configurationClass, onError } = {}) {
  if (typeof run !== "function") {
    throw new TypeError("createPrompt(run) requires a runner function");
  }
  return (strings, ...values) =>
    createReactivePrompt(strings, values, { run, configurationClass, onError });
}

/**
 * Stops a prompt from reacting to further signal changes and aborts any
 * in-flight request.
 */
function disposePrompt(promptSignal) {
  const control = controls.get(promptSignal);
  if (!control) return false;
  control.abort();
  control.dispose();
  controls.delete(promptSignal);
  return true;
}

/**
 * Aborts the in-flight request (if any) without disposing the prompt.
 */
function abortPrompt(promptSignal) {
  const control = controls.get(promptSignal);
  if (!control) return false;
  control.abort();
  return true;
}

export {
  createReactivePrompt,
  createPrompt,
  disposePrompt,
  abortPrompt,
  findConfiguration,
  isAbortError,
  StalePromptError,
};
