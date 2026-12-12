import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { type BuiltTx, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  chainTime,
  hasBundledBlueprint,
  KinPoolContract,
  paymentKeyHash,
  type PoolConfig,
  type SeedUtxo,
} from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { launchSettings, ProtocolSettings } from "./settings.js";

// End-to-end test of the whole Kin Pool lifecycle against a real local devnet
// (Yaci DevKit), with real wallets and the real validator:
//
//   governor launches Settings (1% fee) → alice opens a pool → alice, bob,
//   carol and dave join → alice files a claim → one approval is not enough →
//   a second approval reaches quorum → dave (anyone) pays alice → bob files a
//   claim nobody approves → it expires → the governor pauses the protocol →
//   joining is refused.
//
// It runs ONLY when a devnet is up (INDEXER_URL, exported by the devnet
// component's `just test`) and the blueprint is bundled; otherwise it skips.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Kin Pool on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint — build the on-chain component first.");
    });
  });
}

const ADA = 1_000_000n;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

(canRun ? describe : describe.skip)("Kin Pool on a Yaci devnet", () => {
  it("runs a pool from creation through payout, expiry and pause", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // A freshly started devnet's faucet can refuse a top-up for a while
    // (HTTP 500 "Topup failed") even after it has served one: retry.
    async function topup(address: string, ada: string) {
      for (let attempt = 1; ; attempt++) {
        try {
          await provider.addressTopup(address, ada);
          return;
        } catch (err) {
          if (attempt >= 20) throw err;
          await wait(3000);
        }
      }
    }

    // Fresh throwaway wallets funded by the devnet faucet (amounts in ADA).
    async function newWallet() {
      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      await topup(address, "10"); // collateral
      await topup(address, "1000");
      await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 2);
      return { wallet, address, key: paymentKeyHash(address) };
    }
    const governor = await newWallet();
    const [alice, bob, carol, dave, eve] = [
      await newWallet(),
      await newWallet(),
      await newWallet(),
      await newWallet(),
      await newWallet(),
    ] as const;

    const network = await resolveNetwork(
      {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );

    async function submit(built: BuiltTx, address: string): Promise<string> {
      await built.sign();
      try {
        await built.submit();
      } catch (err) {
        // Surface the ledger's reason (e.g. a script failure) in the test log.
        const seen = new WeakSet();
        console.error(
          "submit refused:",
          JSON.stringify(
            err,
            (k, v) => {
              if (typeof v === "bigint") return v.toString();
              if (v instanceof Error) return { message: v.message, ...v };
              if (typeof v === "object" && v !== null) {
                if (seen.has(v)) return undefined;
                seen.add(v);
              }
              return v;
            },
            1,
          )?.slice(0, 6000),
        );
        throw err;
      }
      await waitForTx(provider, built.txHash, address);
      return built.txHash;
    }

    // 1. The governor launches the protocol Settings: live, 1% fee to their key.
    const launch = await launchSettings({
      provider,
      wallet: governor.wallet,
      network,
      applyDelay: 0,
      params: { feeBps: 100 },
    });
    await submit(launch.built, governor.address);
    const settings = new ProtocolSettings({
      provider,
      wallet: governor.wallet,
      network,
      deployment: launch.deployment,
    });
    expect((await settings.read()).params).toEqual({
      paused: false,
      feeBps: 100,
      feeKeyHash: governor.key,
    });

    const as = (w: { wallet: MeshWallet }) =>
      // The devnet's short epochs give a short forecast horizon: keep windows small.
      new KinPoolContract({ provider, network, wallet: w.wallet, settings: settings.ref, ttlMs: 30_000 });

    // 2. Alice opens a pool: 10 ADA premium, 60% quorum, 60 s vote window.
    const config: PoolConfig = {
      premium: 10n * ADA,
      maxPayout: 25n * ADA,
      quorumBps: 6_000,
      voteWindowMs: 60_000,
      waitingPeriodMs: 0,
      curator: null,
    };
    const created = await as(alice).createPool(config, { name: "Devnet farmers" });
    await submit(created.built, alice.address);
    const seed: SeedUtxo = created.pool.seed;
    let pool = await as(alice).fetchPool(seed);
    expect(pool?.balance).toBe(5n * ADA);
    expect(pool?.datum.members).toEqual([]);

    // 3. Four members join, each paying the premium in and the fee out.
    for (const m of [alice, bob, carol, dave]) {
      await submit(await as(m).join(seed), m.address);
    }
    pool = await as(alice).fetchPool(seed);
    expect(pool!.balance).toBe(45n * ADA);
    expect(pool!.datum.members.map((m) => m.key)).toEqual([alice.key, bob.key, carol.key, dave.key]);
    const feeOutputs = (await provider.fetchAddressUTxOs(as(alice).keyAddress(governor.key))).filter(
      (u) => u.output.plutusData !== undefined,
    );
    expect(feeOutputs.length).toBe(4);

    // Joining twice is refused.
    await expect(as(bob).join(seed)).rejects.toThrow(/already a member/);

    // Members can vote only on claims filed after they joined.
    const lastJoin = Math.max(...pool!.datum.members.map((m) => m.joinedAt));
    await waitUntil(provider, lastJoin + 2_000);

    // 4. Alice files a 20 ADA claim.
    await submit(
      await as(alice).fileClaim(seed, 20n * ADA, "ipfs://bafy-hailstorm-crop-damage"),
      alice.address,
    );
    pool = await as(alice).fetchPool(seed);
    expect(pool!.datum.claims).toHaveLength(1);
    expect(pool!.datum.claims[0]!.claimant).toBe(alice.key);

    // Alice can't vote on her own claim.
    await expect(as(alice).vote(seed, 0, true)).rejects.toThrow(/cannot vote/);

    // 5. Bob approves: 1 of 3 eligible voters is below the 60% quorum, so the
    //    validator refuses the payout.
    await submit(await as(bob).vote(seed, 0, true), bob.address);
    await expect(as(dave).payout(seed, 0)).rejects.toThrow();

    // 6. Carol approves: 2 of 3 = 66% ≥ 60%. Dave (anyone) submits the payout,
    //    to Alice's own wallet address; an address that isn't hers is refused.
    await submit(await as(carol).vote(seed, 0, true), carol.address);
    await expect(as(dave).payout(seed, 0, { to: dave.address })).rejects.toThrow(/claimant/);
    await submit(await as(dave).payout(seed, 0, { to: alice.address }), dave.address);
    pool = await as(alice).fetchPool(seed);
    expect(pool!.balance).toBe(25n * ADA);
    expect(pool!.datum.claims).toEqual([]);
    const paid = (await provider.fetchAddressUTxOs(alice.address)).find(
      (u) => u.output.plutusData !== undefined,
    );
    expect(paid?.output.amount.find((a) => a.unit === "lovelace")?.quantity).toBe(String(20n * ADA));

    // 7. Bob files a claim that nobody approves; after the window it expires.
    await submit(await as(bob).fileClaim(seed, 5n * ADA, "https://example.org/bob-receipt"), bob.address);
    await submit(await as(carol).vote(seed, 1, false), carol.address);
    pool = await as(alice).fetchPool(seed);
    const deadline = pool!.datum.claims[0]!.deadline;
    await expect(as(eve).expire(seed, 1)).rejects.toThrow(/still open/);
    await waitUntil(provider, deadline + 2_000);
    await submit(await as(eve).expire(seed, 1), eve.address);
    pool = await as(alice).fetchPool(seed);
    expect(pool!.datum.claims).toEqual([]);
    expect(pool!.balance).toBe(25n * ADA);
    expect(pool!.datum.nextClaimId).toBe(2);

    // 8. The governor pauses the protocol (propose, wait, apply): new members
    //    are refused while it is paused.
    const proposal = await settings.proposePaused(true);
    await submit(proposal.built, governor.address);
    await waitUntil(provider, proposal.applyAfter);
    await submit(await settings.apply(), governor.address);
    expect((await settings.read()).params.paused).toBe(true);
    await expect(as(eve).join(seed)).rejects.toThrow(/paused/);
    expect((await chainTime(provider)) > 0).toBe(true);
  }, 900_000);
});
