# Selo frontend (Preprod)

Plain React + Vite dApp for Selo. It uses the browser-safe SDK in `../off-chain` straight from source and reads
`../off-chain/deployments/preprod.json`. Wallets: any CIP-30 wallet on Preprod (Lace, Eternl).

## Run locally

```bash
npm --prefix ../off-chain ci && npm --prefix ../off-chain run bundle-blueprint
npm ci
cp .env.example .env.local   # then fill in PROVIDER_API_KEY
npm run dev
```

## Interface and state

The [Selo brand guide](BRAND.md) covers color, type, feedback and motion.
Zustand keeps the sidebar preference for the current tab and market filters in memory.
TanStack Query shares market reads across pages for 20 seconds. A cold visit can show a
labelled preview from known vaults while discovery finishes. Visible market views poll
every 20 seconds. Wallet balances are keyed by address and kept in memory.

Run `npm test` for the cache and contrast checks and `npm run build` for a production build.
`npm run test:live` (with `npm run dev` running and a provider key set) checks the wallet path against Preprod: a
wallet-shaped CIP-30 payer builds a real Buy and a real Write, and the node refuses each only for the missing signature. Point it at the
hosted app with `SELO_BASE=https://selo-kappa.vercel.app`.

## Rendering the glass artwork

The browser loads transparent WebPs from `public/art`. To regenerate them locally,
install a C++17 compiler, pkg-config and libwebp, then run `sh art/render.sh` from
`frontend`. The renderer uses up to 12 CPU threads. Rebuilding the artwork is
independent of the frontend build.

In [render.cpp](art/render.cpp), `artwork` defines the five shapes, `room` controls
the studio lighting and `glass` controls absorption, refraction and reflections.
The smaller exports serve dashboard cards. The landing page keeps its interactive
shaders and uses the rendered strands and vortex if WebGL is unavailable.

## Provider key stays on the server

The browser only ever calls `/api/provider/*`. Locally the Vite dev server forwards those calls and adds the key;
when hosted, `api/provider.ts` (a Vercel Edge Function) does the same with a path allowlist, a 32 kB body limit,
a 5 s shared read cache and an optional `PROVIDER_API_KEY_BACKUP` for quota errors. The build fails if
`VITE_PROVIDER_API_KEY` is set, so a key can never be bundled.

## Deploy on Vercel

Import the repository, set **Root Directory** to `frontend`, and add the environment variables `PROVIDER_URL`
(e.g. `https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0`) and `PROVIDER_API_KEY`. `vercel.json` installs the
SDK's dependencies from `../off-chain` and regenerates its bundled blueprint during the install step.
