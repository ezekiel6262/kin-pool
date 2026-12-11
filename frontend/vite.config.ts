import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { HttpsProxyAgent } from "https-proxy-agent";
import { defineConfig, type ProxyOptions } from "vite";
import wasm from "vite-plugin-wasm";

const local = (path: string) => fileURLToPath(new URL(`./node_modules/${path}`, import.meta.url));
const offChain = (path: string) => fileURLToPath(new URL(`../off-chain/${path}`, import.meta.url));

// Koios answers the browser's CORS preflight but not the request that follows,
// so the dev and preview servers relay /koios/<network>/... to Koios and the
// browser only ever talks to its own origin. Blockfrost supports CORS and is
// called directly. An HTTPS_PROXY in the environment is honoured.
const upstreamProxy = process.env.HTTPS_PROXY || process.env.https_proxy;
const koiosRelay: Record<string, ProxyOptions> = Object.fromEntries(
  ["preprod", "preview", "api"].map((net) => [
    `/koios/${net}`,
    {
      target: `https://${net}.koios.rest`,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(`/koios/${net}`, ""),
      ...(upstreamProxy ? { agent: new HttpsProxyAgent(upstreamProxy) } : {}),
    },
  ]),
);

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
  server: { port: 5173, host: true, proxy: koiosRelay },
  preview: { proxy: koiosRelay },
  build: { target: "es2022", chunkSizeWarningLimit: 8000 },
});
