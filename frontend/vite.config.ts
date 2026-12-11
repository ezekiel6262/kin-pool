import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import wasm from "vite-plugin-wasm";

const local = (path: string) => fileURLToPath(new URL(`./node_modules/${path}`, import.meta.url));
const offChain = (path: string) => fileURLToPath(new URL(`../off-chain/${path}`, import.meta.url));

// The dApp uses the off-chain component's library straight from its source
// (../off-chain/src), with that component's own @meshsdk/core install, so the
// browser runs exactly the transaction code the tests exercise.
export default defineConfig({
  plugins: [react(), wasm()],
  resolve: {
    alias: {
      "kin-pool-off-chain": offChain("src/index.ts"),
      "@meshsdk/core": offChain("node_modules/@meshsdk/core"),
      "@meshsdk/core-cst": offChain("node_modules/@meshsdk/core-cst"),
      // Node built-ins Mesh's serialization imports, as browser polyfills.
      buffer: local("buffer/index.js"),
      crypto: local("crypto-browserify/index.js"),
      stream: local("stream-browserify/index.js"),
      events: local("events/events.js"),
      util: local("util/util.js"),
      vm: local("vm-browserify/index.js"),
    },
  },
  define: { global: "globalThis" },
  server: { port: 5173, host: true },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
});
