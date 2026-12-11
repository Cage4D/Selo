// Browser-safe library entry point for Selo off-chain SDK.
// Zero Node-only imports: safe for Vite/React frontends and Node backends.
// Node-only env/wallet/CLI helpers live behind the "Selo-off-chain/node" subpath.

export * from "./selo/types.js";
export * from "./selo/series.js";
export * from "./selo/datum.js";
export * from "./selo/scripts.js";
export * from "./selo/vault.js";
export * from "./selo/discovery.js";
export * from "./settings.js";

// Re-export unmodified ContractsLibrary linear vesting builders for claiming
// and recovering Selo vested option grants from a browser or CLI.
export {
  cancelParts as vestingCancelParts,
  claimParts as vestingClaimParts,
  lockParts as vestingLockParts,
  vestingScript,
  vestingScriptAddress,
} from "@contracts-library/meshjs";
