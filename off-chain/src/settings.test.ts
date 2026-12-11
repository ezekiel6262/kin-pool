import { mConStr0, serializeData } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  decodeSettings,
  type KinParams,
  protocolSettingsData,
  type SettingsDeployment,
  settingsRefFor,
} from "./settings.js";

// Offline: Settings script derivation and datum encoding are pure.
const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: {
    txHash: "0000000000000000000000000000000000000000000000000000000000000000",
    outputIndex: 0,
  },
  authKeyHash: "00000000000000000000000000000000000000000000000000000000",
  applyDelay: 0,
};

const FEE_KEY = "fefefefefefefefefefefefefefefefefefefefefefefefefefefefe";
const LIVE: KinParams = { paused: false, feeBps: 100, feeKeyHash: FEE_KEY };

const encode = (current: KinParams, next: KinParams | null, nextApply: number | null) =>
  serializeData(
    settingsDatumToData({
      current: protocolSettingsData(current),
      next: next ? protocolSettingsData(next) : null,
      nextApply,
    }),
    "Mesh",
  );

describe("Kin Pool protocol settings", () => {
  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773"); // "settings"
    expect(ref.address.startsWith("addr_test")).toBe(true);
  });

  it("binds the instance to its seed UTxO", () => {
    const other = { ...DEPLOYMENT, seedUtxo: { ...DEPLOYMENT.seedUtxo, outputIndex: 1 } };
    expect(settingsRefFor(other, 0).policyId).not.toBe(settingsRefFor(DEPLOYMENT, 0).policyId);
  });

  it.each([true, false])("round-trips paused = %s with a pending fee change", (paused) => {
    const current = { ...LIVE, paused };
    const next = { ...LIVE, paused: !paused, feeBps: 250 };
    expect(decodeSettings(encode(current, next, 1_700_000_000_000)).state).toEqual({
      params: current,
      pending: { params: next, applyAfter: 1_700_000_000_000 },
    });
  });

  it("decodes a datum with no pending proposal", () => {
    expect(decodeSettings(encode(LIVE, null, null)).state).toEqual({ params: LIVE, pending: null });
  });

  it("encodes the single-field record the typed Settings validator requires", () => {
    // Constr 0 [ Constr 0 [ False, 100, fee key ] ]
    expect(protocolSettingsData(LIVE)).toEqual(
      mConStr0([mConStr0([mConStr0([]), 100, FEE_KEY])]),
    );
  });

  it("rejects a value that is not a ProtocolSettings record", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: mConStr0([5]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(cbor)).toThrow(/not a ProtocolSettings record/);
  });

  it.each([-1, 10_001, 1.5])("refuses a fee of %s bps", (feeBps) => {
    expect(() => protocolSettingsData({ ...LIVE, feeBps })).toThrow(/feeBps/);
  });

  it("refuses a malformed fee key", () => {
    expect(() => protocolSettingsData({ ...LIVE, feeKeyHash: "abc" })).toThrow(/feeKeyHash/);
  });
});
