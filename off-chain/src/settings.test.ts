import { mConStr0, serializeData } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  decodeSettings,
  defaultPreprodSeloParams,
  protocolSettingsData,
  type SettingsDeployment,
  settingsRefFor,
} from "./settings.js";

const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: {
    txHash: "0000000000000000000000000000000000000000000000000000000000000000",
    outputIndex: 0,
  },
  authKeyHash: "00000000000000000000000000000000000000000000000000000000",
  applyDelay: 600_000,
};

const FEE_ADDR =
  "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";

describe("Selo ProtocolSettings off-chain", () => {
  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773");
    expect(ref.address.startsWith("addr_test")).toBe(true);
  });

  it("round-trips full SeloParams including pending proposal", () => {
    const current = defaultPreprodSeloParams(FEE_ADDR);
    const next = { ...current, paused: true, feeBps: 15n };
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsData(current),
        next: protocolSettingsData(next),
        nextApply: 1_766_000_000_000,
      }),
      "Mesh",
    );
    const { state } = decodeSettings(cbor, 0);
    expect(state.current).toEqual(current);
    expect(state.pending).toEqual({ params: next, applyAfter: 1_766_000_000_000 });
  });

  it("decodes a datum with no pending proposal", () => {
    const current = defaultPreprodSeloParams(FEE_ADDR);
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsData(current),
        next: null,
        nextApply: null,
      }),
      "Mesh",
    );
    expect(decodeSettings(cbor, 0).state).toEqual({ current, pending: null });
  });

  it("rejects malformed ProtocolSettings values", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: mConStr0([5]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(cbor, 0)).toThrow();
  });
});
