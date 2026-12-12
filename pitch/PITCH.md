# Kin Pool — pitch outline

The slides are in [`Kin-Pool-pitch.pdf`](Kin-Pool-pitch.pdf), built from
[`deck/pitch.html`](deck/pitch.html) (open it in a browser and print to PDF at
1280×720 to rebuild).

1. **Problem** — Hundreds of millions of people (smallholder farmers, gig
   workers, cooperatives, diaspora groups) have no affordable insurance and
   rely on informal mutual-aid funds that depend on trusting whoever holds the
   money.
2. **Solution** — Kin Pool: a mutual-aid pool held by a Cardano smart
   contract. The rules are fixed at creation, members vote on claims, and
   payouts follow the rules automatically. Nobody holds the money.
3. **Demo** — create a pool on preprod, members join, a claim is filed and
   voted on, and the payout is made in the frontend.
4. **Why Cardano** — eUTxO gives predictable fees and one state UTxO per pool;
   native time bounds make the waiting periods and vote windows enforceable;
   contracts-library Settings gives time-locked governance (pause, fee).
5. **Business model**
   - Protocol fee on every premium (1% at launch, time-locked governance).
   - Pool-as-a-service for cooperatives, unions, DAOs and microfinance
     institutions: curated pools, onboarding and reporting.
   - Evidence and assessor marketplace: paid, verified loss reports.
   - Reinsurance and treasury partnerships for pool reserves.
6. **Market and go-to-market** — start with existing groups that already pool
   money (farming cooperatives, savings groups), with local-currency
   stablecoin on- and off-ramps.
7. **Roadmap** — native stablecoin premiums, multi-UTxO pools for scale,
   assessor roles, reinsurance layer, mainnet audit.
8. **Team** — see the README.
