import { describe, expect, it } from "vitest";
import { formatPoolId, parsePoolId, type PoolConfig, validatePoolConfig } from "kin-pool-off-chain";

import deployment from "../../deployments/preprod.json";

// The dApp is driven by deployments/preprod.json: check that the record is
// well formed and that every pool listed in it can be opened by id.

const hex = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);

describe("deployments/preprod.json", () => {
  it("targets preprod", () => {
    expect(deployment.network).toBe("preprod");
  });

  it("records the Settings instance when deployed", () => {
    const d = deployment as any;
    if (!d.settings) return;
    expect(d.settingsInstance.policyId).toMatch(hex(56));
    expect(d.settingsInstance.address).toMatch(/^addr_test1/);
  });

  it("records the kin_pool validator when deployed", () => {
    const d = deployment as any;
    if (!d.validator) return;
    expect(d.validator.title).toMatch(/kin_pool/);
    expect(d.validator.compiledCode).toMatch(/^[0-9a-f]+$/);
  });

  it("lists pools with valid ids, policies and addresses", () => {
    for (const p of deployment.pools as any[]) {
      expect(p.name.length).toBeGreaterThan(0);
      expect(formatPoolId(parsePoolId(p.id))).toBe(p.id);
      expect(p.policyId).toMatch(hex(56));
      expect(p.address).toMatch(/^addr_test1/);
    }
  });
});

describe("pool ids typed into the app", () => {
  it("round-trip", () => {
    const id = `${"ab".repeat(32)}#3`;
    expect(parsePoolId(id)).toEqual({ txHash: "ab".repeat(32), outputIndex: 3 });
    expect(formatPoolId(parsePoolId(id))).toBe(id);
  });

  it("reject malformed ids", () => {
    expect(() => parsePoolId("not-a-pool")).toThrow();
    expect(() => parsePoolId(`${"ab".repeat(32)}`)).toThrow();
  });
});

describe("create-pool form validation", () => {
  const ok: PoolConfig = {
    premium: 10_000_000n,
    maxPayout: 50_000_000n,
    quorumBps: 6000,
    voteWindowMs: 3_600_000,
    waitingPeriodMs: 0,
    curator: null,
  };

  it("accepts sensible rules", () => {
    expect(validatePoolConfig(ok)).toEqual([]);
  });

  it("rejects a zero premium and an impossible quorum", () => {
    expect(validatePoolConfig({ ...ok, premium: 0n }).length).toBeGreaterThan(0);
    expect(validatePoolConfig({ ...ok, quorumBps: 20_000 }).length).toBeGreaterThan(0);
  });
});
