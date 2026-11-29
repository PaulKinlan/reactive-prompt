export class PromptConfiguration {
  #debug = false;
  #type = Symbol.for("prompt-configuration");

  constructor({ debug = false } = {}) {
    this.#debug = debug;
  }

  get debug() {
    return this.#debug;
  }

  set debug(value) {
    this.#debug = value;
  }

  get type() {
    return this.#type;
  }
}

export const isConfiguration = (configuration) => {
  return (
    configuration != null &&
    typeof configuration === "object" &&
    (configuration instanceof PromptConfiguration ||
      (configuration.type != undefined &&
        typeof configuration.type === "symbol" &&
        Symbol.keyFor(configuration.type) === "prompt-configuration"))
  );
};
