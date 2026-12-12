import {
  type BuiltTx,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  type ISubmitter,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  closeParts,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import {
  constrIndex,
  decodeProtocolSettingsJson,
  type PlutusJson,
  protocolSettingsData,
} from "./selo/datum.js";
import { validateSeloParams } from "./selo/series.js";
import {
  MAX_DURATION_CAP_MS,
  SeloError,
  type SeloParams,
} from "./selo/types.js";

export type SeloProvider = IFetcher & ISubmitter;

export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

/**
 * How long a propose transaction stays valid. It must outlast block production
 * (~20 s on public networks) plus submission; apply waits for it to end.
 */
export const PROPOSE_TTL_MS = 180_000;

/**
 * The chain's "now": the latest block's time (POSIX ms). Validity ranges built
 * from it never start ahead of the slot the node checks them against.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}

export type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  /** Payment key hash allowed to propose and apply changes. */
  authKeyHash: string;
  /** Minimum ms between a proposal's validity window and its apply. */
  applyDelay: number;
};

export type SettingsState = {
  current: SeloParams;
  pending: { params: SeloParams; applyAfter: number } | null;
};

export function defaultPreprodSeloParams(feeAddress: string): SeloParams {
  return {
    paused: false,
    feeBps: 5n,
    feeAddress,
    minDurationMs: 600_000n,
    maxDurationMs: MAX_DURATION_CAP_MS,
    // Measured worst-case staked vault UTxO (beacon + strike + inline VaultDatum)
    // requires 2,133,450 lovelace; 2.5 ADA gives clean headroom and returns at Reclaim.
    minDepositLovelace: 2_500_000n,
  };
}

export function defaultDevnetSeloParams(feeAddress: string): SeloParams {
  return {
    paused: false,
    feeBps: 5n,
    feeAddress,
    minDurationMs: 10_000n,
    maxDurationMs: MAX_DURATION_CAP_MS,
    minDepositLovelace: 2_500_000n,
  };
}

export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  const auth = { kind: "key", hash: deployment.authKeyHash } as const;
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: auth,
    applyAuth: auth,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: number,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

/** Plutus `Option`: `Constr 0 [x]` is Some(x), `Constr 1 []` is None. */
function decodeOption(value: PlutusJson | undefined): PlutusJson | null {
  return constrIndex(value) === 0 ? (value?.fields?.[0] ?? null) : null;
}

/** Decode the ContractsLibrary Settings UTxO inline datum for Selo. */
export function decodeSettings(
  datumCbor: string,
  networkId: 0 | 1 = 0,
): {
  state: SettingsState;
  datum: SettingsDatum;
} {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [currentRaw, nextRaw, nextApplyRaw] = json.fields ?? [];
  const current = decodeProtocolSettingsJson(currentRaw, networkId);
  const nextVal = decodeOption(nextRaw);
  const nextApplyVal = decodeOption(nextApplyRaw);

  const pending =
    nextVal && nextApplyVal?.int !== undefined
      ? {
          params: decodeProtocolSettingsJson(nextVal, networkId),
          applyAfter: Number(nextApplyVal.int),
        }
      : null;

  return {
    state: { current, pending },
    datum: {
      current: protocolSettingsData(current),
      next: pending ? protocolSettingsData(pending.params) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) {
    throw new SeloError(
      "INVALID_PARAMS",
      "The wallet's change address has no payment key",
    );
  }
  return pubKeyHash;
}

export type SettingsInput = {
  provider: SeloProvider;
  wallet: TxWallet;
  network: NetworkInput;
};

/**
 * Launch a new Selo Settings instance owned by the wallet's payment key.
 * Returns the built UNSIGNED transaction and the deployment descriptor.
 */
export async function launchSettings(
  input: SettingsInput & {
    applyDelay?: number;
    params?: SeloParams;
  },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment; params: SeloParams }> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);
  const seed = utxos.find((u) => !u.script);
  if (seed === undefined) {
    throw new SeloError(
      "INSUFFICIENT_FUNDS",
      "No spendable non-script UTxOs found in wallet",
    );
  }

  const params = input.params ?? defaultPreprodSeloParams(changeAddress);
  validateSeloParams(params);

  const authKeyHash = paymentKeyHash(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: { txHash: seed.txHash, outputIndex: seed.outputIndex },
    authKeyHash,
    applyDelay: input.applyDelay ?? 0,
  };

  const netId = networkConfig(input.network).networkId === 1 ? 1 : 0;
  const parts = launchParts({
    script: settingsScriptFor(deployment),
    seedUtxo: toMeshUtxo(seed),
    datum: {
      current: protocolSettingsData(params),
      next: null,
      nextApply: null,
    },
    applyAuth: { kind: "key", hash: authKeyHash },
    networkId: netId,
    // Selo's ProtocolSettings carries 6 fields (and both `current` + `next`
    // during `propose`), which requires > 2 ADA min-UTxO.
    minUtxoLovelace: 3_000_000n,
  });
  const built = await builder.build(parts, { payer: input.wallet });
  return { built, deployment, params };
}

/** A launched Selo Settings instance: read, propose, apply, or close (devnet test). */
export class ProtocolSettings {
  readonly ref: SettingsRef;
  private readonly input: SettingsInput;
  private readonly deployment: SettingsDeployment;
  private readonly builder: TxBuilder;
  private readonly networkId: 0 | 1;

  constructor(input: SettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.ref = settingsRefFor(input.deployment, this.networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  async fetch(): Promise<{ utxo: UTxO; state: SettingsState; datum: SettingsDatum }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined || !utxo.output.plutusData) {
      throw new SeloError(
        "SETTINGS_UNAVAILABLE",
        `Settings UTxO not found at ${this.ref.address}.`,
      );
    }
    return { utxo, ...decodeSettings(utxo.output.plutusData, this.networkId) };
  }

  async read(): Promise<SettingsState> {
    return (await this.fetch()).state;
  }

  async propose(
    newParams: SeloParams,
    options?: { now?: number; ttlMs?: number; skipValidationForTest?: boolean },
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    if (!options?.skipValidationForTest) {
      validateSeloParams(newParams);
    }
    const validFrom = options?.now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: options?.ttlMs ?? PROPOSE_TTL_MS,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: protocolSettingsData(newParams),
      proposeAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  async proposePaused(
    paused: boolean,
    options?: { now?: number; ttlMs?: number },
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    const { state } = await this.fetch();
    return this.propose({ ...state.current, paused }, options);
  }

  async apply(now?: number): Promise<BuiltTx> {
    const validFrom = now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  /** Burn the settings NFT and close the instance (for devnet resilience testing). */
  async close(): Promise<BuiltTx> {
    const { utxo } = await this.fetch();
    const parts = closeParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      applyAuth: { kind: "key", hash: this.deployment.authKeyHash },
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}

export { protocolSettingsData };
