// Browser-safe library entry point for Selo off-chain SDK.
// Zero Node-only imports: safe for Vite/React frontends and Node backends.
// Node-only env/wallet/CLI helpers live behind the "Selo-off-chain/node" subpath.

export * from "./selo/types.js";
export * from "./selo/series.js";
export * from "./selo/datum.js";
export * from "./selo/scripts.js";
export * from "./selo/vault.js";
export * from "./selo/listing.js";
export * from "./selo/discovery.js";
export * from "./settings.js";

// Re-export unmodified ContractsLibrary linear vesting & pluggable withdraw-0
// authorization builders for browser and CLI consumers.
export {
  authorizationParts,
  cancelParts as vestingCancelParts,
  claimParts as vestingClaimParts,
  deregisterWithdrawalScript,
  lockParts as vestingLockParts,
  registerWithdrawalScript,
  type ScriptAuthorizer,
  vestingScript,
  vestingScriptAddress,
} from "@contracts-library/meshjs";
