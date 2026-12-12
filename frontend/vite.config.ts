import { Agent } from "node:https";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const offChain = fileURLToPath(new URL("../off-chain", import.meta.url));
// The SDK's deps (e.g. node-cbor via @meshsdk/provider) live in off-chain/node_modules and require
// Node built-ins. Map each to this package's browser copy by absolute path, so it resolves from anywhere.
const local = (rel: string) => fileURLToPath(new URL(`./node_modules/${rel}`, import.meta.url));
const nodeBuiltins: Record<string, string> = {
  buffer: local("buffer/index.js"),
  stream: local("stream-browserify/index.js"),
  util: local("util/util.js"),
  events: local("events/events.js"),
  process: local("process/browser.js"),
};

export default defineConfig(({ mode }) => {
  // Server-only values: never prefixed VITE_, so Vite never inlines them into the bundle.
  const env = loadEnv(mode, process.cwd(), "");
  if (env.VITE_PROVIDER_API_KEY) {
    throw new Error(
      "VITE_PROVIDER_API_KEY is set: a provider key must never be bundled. Use PROVIDER_API_KEY (server-side) instead.",
    );
  }
  // Any Blockfrost-compatible Preprod endpoint works. With only a key, a Blockfrost "preprod…" project id
  // defaults to Blockfrost itself; Blockfrost authenticates with `project_id`, Demeter's ports with `dmtr-api-key`.
  const key = env.PROVIDER_API_KEY ?? "";
  const upstream = (env.PROVIDER_URL || (key.startsWith("preprod") ? "https://cardano-preprod.blockfrost.io/api/v0" : "")).replace(/\/$/, "");
  const authHeader = /blockfrost\.io/.test(upstream) ? "project_id" : "dmtr-api-key";
  if (mode !== "production" && (!upstream || !key)) {
    console.warn("\n  Selo: no chain provider configured, so the dApp cannot load markets.\n  Set PROVIDER_API_KEY (a Blockfrost preprod project id) and, for another Blockfrost-compatible host, PROVIDER_URL,\n  in your shell or in frontend/.env.local. See frontend/.env.example.\n");
  }
  // Reuse TLS connections, and give each address family 2 s to connect: Node's 250 ms default times out
  // on high-latency links when IPv6 is unroutable, which surfaced as intermittent 502s from the proxy.
  const agent = new Agent({ keepAlive: true, maxSockets: 16, autoSelectFamilyAttemptTimeout: 2000 } as ConstructorParameters<typeof Agent>[0]);

  return {
    plugins: [react()],
    define: { global: "globalThis" },
    resolve: {
      alias: [
        // The SDK is consumed from source so the frontend and Johnny's off-chain share one Mesh copy.
        { find: /^Selo-off-chain$/, replacement: `${offChain}/src/index.ts` },
        { find: /^@meshsdk\/core$/, replacement: `${offChain}/node_modules/@meshsdk/core` },
        ...Object.entries(nodeBuiltins).map(([name, path]) => ({ find: new RegExp(`^(node:)?${name}/?$`), replacement: path })),
      ],
    },
    server: {
      fs: { allow: [".", offChain] },
      proxy: upstream
        ? {
            // Local twin of api/provider/[...path].ts: the key is added here, in Node, never in the browser.
            "/api/provider": {
              target: upstream,
              changeOrigin: true,
              agent,
              rewrite: (p) => p.replace(/^\/api\/provider/, ""),
              headers: { [authHeader]: key },
            },
          }
        : undefined,
    },
    build: { target: "es2022", chunkSizeWarningLimit: 8000 },
  };
});
