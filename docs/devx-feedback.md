# DevX feedback: cardano-init and ContractsLibrary

A running log, kept from the first hour. Each entry names the command or file involved.

Environment: macOS (Apple Silicon), Node 24, Aiken v1.1.24 (Homebrew), Yaci DevKit 0.12.0 (npm).

## What worked

- The `cardano-init` scaffold (`--on-chain aiken --off-chain meshjs --devnet yaci --contracts-library`) built and passed `just test` without edits once its tools were installed. Its on-chain tests, off-chain unit tests and the Settings + gift card devnet integration test all passed.
- `CARDANO_INIT_REQUIRE_DEVNET=1` is a good guard. It turns the devnet's graceful skip into a failure, so a green CI run means the devnet really ran.
- The gift card example shows the Settings read pattern (`protocol_settings.read`) and the test helpers (`with_settings`) clearly enough to build on.

## Friction

1. **Library versions don't match at generation.** `on-chain/aiken.toml` pins `contracts-library-aiken` **v0.1.0**, while `off-chain/package.json` pins `@contracts-library/meshjs` **0.2.0**. The scaffold's own comment says to bump them together. We moved Aiken to v0.2.0. Its changelog says the compiled scripts are unchanged, and we confirmed the gift card script hashes were identical before and after.
2. **The first `just test` on a new machine fails.** `devnet/scripts/devnet-test.sh` waits 150 s for the devnet, but the first `yaci-devkit up` downloads about 650 MB (cardano-node 178 MB, yaci-store 2 × 124 MB, ogmios 46 MB, yano 177 MB). Here that took about 5 minutes, so the run failed with "Devnet did not become ready".
3. **A failed first run leaves a corrupt download.** The teardown killed the devnet mid-download and left a partial `~/.yaci-cli/components/store/yaci-store-n2c.zip` (39 of 124.5 MB), which we had to delete by hand.
4. **`yaci-devkit --help` starts the CLI** instead of printing help.
5. **The macOS cardano-node download is x86_64** (`cardano-node-11.0.1-macos-amd64`), so it needs Rosetta on Apple Silicon.
6. **Yaci writes runtime files into the working directory** (`logs/`, `yaci-cli.history`, `.yaci-devnet.log`), and the scaffold's `.gitignore` doesn't cover them.
7. **The scaffold's off-chain devnet integration test is slow:** 373 s of a 407 s `just test` locally. On a GitHub runner it hit vitest's 600 s timeout and failed CI. The cause: `off-chain/src/settings.ts` hard-codes `PROPOSE_TTL_MS = 180_000`, the library sets `nextApply = validFrom + ttl + applyDelay`, and the test proposes twice, so it idles 360 s even with `applyDelay = 0`. We made the window a `ProtocolSettings` option and used 30 s on the devnet: the test now takes 76 s.
8. **Homebrew's Aiken build reports `v1.1.24+unknown`.** That changes the compiler string in `plutus.json` compared with an `aikup` build (`+bacbeb3`). Script hashes are unaffected, but a committed blueprint changes between machines.

## Suggestions

- Generate both library pins from one version source, or have `cardano-init doctor` fail when they differ.
- Ship a `just -f devnet/Justfile fetch` (or make `doctor` pre-download), and give the first run a longer readiness timeout.
- Verify downloads (size or checksum) and resume or discard partial archives.
- Add Yaci's runtime files to the generated `.gitignore`.
- Make the Settings propose window a parameter in the scaffold, and use a short one in the devnet test.
