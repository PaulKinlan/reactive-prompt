function isSignal(obj) {
  return (
    obj !== null &&
    typeof obj === "object" &&
    "brand" in obj &&
    typeof obj.brand === "symbol" &&
    Symbol.keyFor(obj.brand) === "preact-signals"
  );
}

export { isSignal };
