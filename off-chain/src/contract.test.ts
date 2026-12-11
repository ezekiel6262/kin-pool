import { customNetwork, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  alignToSlot,
  approvalsNeeded,
  type Claim,
  claimStatus,
  decodePoolDatum,
  evidenceHex,
  evidenceText,
  formatPoolId,
  getBundledValidator,
  hasBundledBlueprint,
  isApproved,
  KinPoolContract,
  parsePoolId,
  type PoolConfig,
  type PoolDatum,
  poolDatumData,
  protocolFee,
  type SettingsRef,
  validatePoolConfig,
} from "./contract.js";
import { settingsRefFor } from "./settings.js";

// The blueprint is bundled before tests run (the npm "pretest" hook calls
// scripts/bundle-blueprint.mjs). Everything here is pure: no wallet, no network.
const bundled = hasBundledBlueprint();

const SEED = {
  txHash: "0000000000000000000000000000000000000000000000000000000000000000",
  outputIndex: 0,
};

const key = (c: string) => c.repeat(56);
const [ALICE, BOB, CAROL, DAVE, EVE] = ["a", "b", "c", "d", "e"].map(key) as [
  string,
  string,
  string,
  string,
  string,
];

const CONFIG: PoolConfig = {
  premium: 10_000_000n,
  maxPayout: 50_000_000n,
  quorumBps: 6_000,
  voteWindowMs: 3 * 86_400_000,
  waitingPeriodMs: 7 * 86_400_000,
  curator: null,
};

const claim = (overrides: Partial<Claim> = {}): Claim => ({
  id: 0,
  claimant: ALICE,
  amount: 20_000_000n,
  evidence: evidenceHex("ipfs://bafy-flood-photos"),
  filedAt: 1_000,
  deadline: 1_000 + CONFIG.voteWindowMs,
  approvals: [],
  rejections: [],
  ...overrides,
});

const pool = (claims: Claim[] = []): PoolDatum => ({
  config: CONFIG,
  members: [ALICE, BOB, CAROL, DAVE].map((k) => ({ key: k, joinedAt: 0 })),
  claims,
  nextClaimId: claims.length,
});

function settingsRef(outputIndex: number): SettingsRef {
  return settingsRefFor(
    {
      seedUtxo: { ...SEED, outputIndex },
      authKeyHash: "00000000000000000000000000000000000000000000000000000000",
      applyDelay: 0,
    },
    0,
  );
}

function offlineContract(settings: SettingsRef): KinPoolContract {
  return new KinPoolContract({
    // Pure derivation does not touch these; cast for the offline test.
    provider: undefined as never,
    wallet: undefined as never,
    network: "preprod",
    settings,
  });
}

describe("Kin Pool scripts", () => {
  it.runIf(bundled)("bundles the kin_pool validator from the blueprint", () => {
    expect(getBundledValidator().length).toBeGreaterThan(0);
  });

  it.runIf(bundled)("derives the pool policy id, address and state token", () => {
    const scripts = offlineContract(settingsRef(0)).scriptsFor(SEED);
    expect(scripts.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(scripts.address.startsWith("addr_test")).toBe(true);
    // KINPOOL in hex
    expect(scripts.unit).toBe(`${scripts.policyId}4b494e504f4f4c`);
  });

  it.runIf(bundled)("gives each seed and each Settings instance its own pool", () => {
    const a = offlineContract(settingsRef(0)).scriptsFor(SEED);
    const b = offlineContract(settingsRef(0)).scriptsFor({ ...SEED, outputIndex: 1 });
    const c = offlineContract(settingsRef(1)).scriptsFor(SEED);
    expect(new Set([a.policyId, b.policyId, c.policyId]).size).toBe(3);
  });
});

describe("Kin Pool datum", () => {
  it("round-trips a pool with members and votes through CBOR", () => {
    const datum: PoolDatum = {
      ...pool([claim({ approvals: [BOB], rejections: [CAROL] }), claim({ id: 1, claimant: DAVE })]),
      config: { ...CONFIG, curator: EVE },
    };
    const cbor = serializeData(poolDatumData(datum), "Mesh");
    expect(decodePoolDatum(cbor)).toEqual(datum);
  });

  it("rejects a datum of another shape", () => {
    expect(() => decodePoolDatum(serializeData(42, "Mesh"))).toThrow(/Pool datum/);
  });
});

describe("Kin Pool rules", () => {
  it("excludes the claimant and late joiners from the quorum", () => {
    const d = pool();
    d.members.push({ key: EVE, joinedAt: 5_000 }); // joined after filing
    // 3 eligible (bob, carol, dave) at 60% → 2 approvals needed.
    expect(approvalsNeeded(d, claim())).toBe(2);
    expect(isApproved(d, claim({ approvals: [BOB] }))).toBe(false);
    expect(isApproved(d, claim({ approvals: [BOB, CAROL] }))).toBe(true);
  });

  it("never approves a claim with no eligible voter", () => {
    const solo: PoolDatum = { ...pool(), members: [{ key: ALICE, joinedAt: 0 }] };
    expect(approvalsNeeded(solo, claim())).toBe(Infinity);
    expect(isApproved(solo, claim())).toBe(false);
  });

  it("tracks a claim from voting to approved or expired", () => {
    const d = pool();
    const c = claim();
    expect(claimStatus(d, c, c.deadline)).toBe("voting");
    expect(claimStatus(d, c, c.deadline + 1)).toBe("expired");
    expect(claimStatus(d, claim({ approvals: [BOB, DAVE] }), c.deadline + 1)).toBe("approved");
  });

  it("rounds the protocol fee down, as on chain", () => {
    expect(protocolFee(10_000_000n, 100)).toBe(100_000n);
    expect(protocolFee(99n, 100)).toBe(0n);
  });

  it("validates pool rules before creation", () => {
    expect(validatePoolConfig(CONFIG)).toEqual([]);
    expect(validatePoolConfig({ ...CONFIG, quorumBps: 0, premium: 0n })).toHaveLength(2);
    expect(validatePoolConfig({ ...CONFIG, curator: "nope" })).toHaveLength(1);
  });

  it("limits evidence to 128 bytes and decodes it back", () => {
    expect(evidenceText(evidenceHex("ipfs://bafy"))).toBe("ipfs://bafy");
    expect(() => evidenceHex("x".repeat(129))).toThrow(/128 bytes/);
  });

  it("formats and parses pool ids", () => {
    const id = formatPoolId({ txHash: "ab".repeat(32), outputIndex: 3 });
    expect(parsePoolId(id)).toEqual({ txHash: "ab".repeat(32), outputIndex: 3 });
    expect(() => parsePoolId("not-a-pool")).toThrow();
  });

  it("aligns validity bounds to slot starts", () => {
    const devnet = customNetwork({ name: "devnet", systemStart: 1_000, slotLengthMs: 1_000, epochLength: 100 });
    expect(alignToSlot(devnet, 5_999)).toBe(5_000);
    expect(alignToSlot(devnet, 6_000)).toBe(6_000);
  });
});
