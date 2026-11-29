import { defineConfig } from "vite";
import { resolve } from "path";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [],
  server: {
    host: "0.0.0.0",
    hmr: true, // Change this line to false disable auto-refreshing.
  },
  resolve: {
    alias: {
      "@paulkinlan/reactive-prompt": resolve(__dirname, "lib"),
    },
  },
  build: {
    lib: {
      formats: ["es"],
      entry: {
        index: resolve(__dirname, "lib/index.js"),
        openai: resolve(__dirname, "lib/openai.js"),
        claude: resolve(__dirname, "lib/claude.js"),
        chrome: resolve(__dirname, "lib/chrome.js"),
        "ai-sdk": resolve(__dirname, "lib/ai-sdk.js"),
        core: resolve(__dirname, "lib/core.js"),
        gemini: resolve(__dirname, "lib/gemini.js"),
        ollama: resolve(__dirname, "lib/ollama.js"),
        "utils/index": resolve(__dirname, "lib/utils/index.js"),
      },
    },
    rollupOptions: {
      // make sure to externalize deps that shouldn't be bundled
      // into your library
      external: [
        "@anthropic-ai/sdk",
        "@preact/signals-core",
        "@google/genai",
        "ollama",
        "ollama/browser",
        "openai",
      ],
      output: {
        // Provide global variables to use in the UMD build
        // for externalized deps
        globals: {
          signalsCore: "@preact/signals-core",
        },
      },
    },
    sourcemap: true,
  },
  test: {
    include: ["test/**/*.test.js"],
    environment: "node",
    testTimeout: 30000,
  },
});
