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

## Provider key stays on the server

The browser only ever calls `/api/provider/*`. Locally the Vite dev server forwards those calls and adds the key;
when hosted, `api/provider.ts` (a Vercel Edge Function) does the same with a path allowlist, a 32 kB body limit,
a 5 s shared read cache and an optional `PROVIDER_API_KEY_BACKUP` for quota errors. The build fails if
`VITE_PROVIDER_API_KEY` is set, so a key can never be bundled.

## Deploy on Vercel

Import the repository, set **Root Directory** to `frontend`, and add the environment variables `PROVIDER_URL`
(e.g. `https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0`) and `PROVIDER_API_KEY`. `vercel.json` installs the
SDK's dependencies from `../off-chain` and regenerates its bundled blueprint during the install step.
