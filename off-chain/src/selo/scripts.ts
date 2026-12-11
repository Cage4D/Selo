import {
  applyCborEncoding,
  applyParamsToScript,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
} from "@meshsdk/core";
import { vestingScript } from "@contracts-library/meshjs";

import { bundledBlueprint } from "../blueprint.generated.js";
import { vaultParamsToData } from "./datum.js";
import { SeloError, type VaultScriptParams } from "./types.js";

export const LANGUAGE_VERSION = "V3" as const;

export const TUSDM_NAME_HEX = "745553444d"; // "tUSDM"
export const TPROJ_NAME_HEX = "7450524f4a"; // "tPROJ"

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type SeloBlueprintValidators = {
  vault: string;
  faucet: string;
};

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new SeloError(
      "INVALID_PARAMS",
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

export function getSeloValidators(blueprint: Blueprint): SeloBlueprintValidators {
  return {
    vault: findValidator(blueprint, "vault.mint"),
    faucet: findValidator(blueprint, "faucet.mint"),
  };
}

export function getBundledSeloValidators(): SeloBlueprintValidators {
  if (bundledBlueprint === null) {
    throw new SeloError(
      "INVALID_PARAMS",
      "No blueprint was bundled into this build. Build on-chain (`just build`) first.",
    );
  }
  return getSeloValidators(bundledBlueprint);
}

/** Pinned ContractsLibrary linear_vesting script hash (28 bytes / 56 hex chars). */
export function pinnedVestingHash(): string {
  const s = vestingScript();
  return resolveScriptHash(s.code, s.version);
}

export type AppliedVaultScript = {
  script: PlutusScript;
  policyId: string;
  enterpriseAddress: string;
  params: VaultScriptParams;
  addressWithStake: (
    stakeCredentialHash: string | undefined,
    networkId?: 0 | 1,
    isScriptStake?: boolean,
  ) => string;
};

/**
 * Apply deployment parameters to the Selo multipurpose vault validator.
 * Pure: safe for browsers and offline derivation.
 */
export function applyVaultScript(
  params: VaultScriptParams,
  networkId: 0 | 1 = 0,
  blueprint?: Blueprint,
): AppliedVaultScript {
  const { vault } = blueprint
    ? getSeloValidators(blueprint)
    : getBundledSeloValidators();

  const code = applyParamsToScript(vault, vaultParamsToData(params), "Mesh");
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  const policyId = resolveScriptHash(code, LANGUAGE_VERSION);
  const enterpriseAddress = serializePlutusScript(script, undefined, networkId).address;

  return {
    script,
    policyId,
    enterpriseAddress,
    params,
    addressWithStake: (
      stakeCredentialHash: string | undefined,
      netId: 0 | 1 = networkId,
      isScriptStake = false,
    ) =>
      serializePlutusScript(
        script,
        stakeCredentialHash,
        netId,
        isScriptStake,
      ).address,
  };
}

export type AppliedFaucetScript = {
  script: PlutusScript;
  policyId: string;
  tusdmTokenName: string;
  tprojTokenName: string;
  tusdmUnit: string;
  tprojUnit: string;
};

export function getFaucetScript(blueprint?: Blueprint): AppliedFaucetScript {
  const { faucet } = blueprint
    ? getSeloValidators(blueprint)
    : getBundledSeloValidators();
  const code = applyCborEncoding(faucet);
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  const policyId = resolveScriptHash(code, LANGUAGE_VERSION);
  return {
    script,
    policyId,
    tusdmTokenName: TUSDM_NAME_HEX,
    tprojTokenName: TPROJ_NAME_HEX,
    tusdmUnit: policyId + TUSDM_NAME_HEX,
    tprojUnit: policyId + TPROJ_NAME_HEX,
  };
}
