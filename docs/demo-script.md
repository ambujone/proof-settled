# ProofBook — demo video script (≤ 5 min)

A tight, wallet-free walkthrough. The on-chain money shot is `npm run e2e` (no browser
wallet needed); the app carries the visual story (markets, live scores, Proof Inspector —
all render without connecting a wallet). Record with any screen recorder; aim for ~4:30.

**Before you hit record**
- Terminal ready: `cd` into the repo root, toolchain on PATH
  (`source ~/.cargo/env && export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"`),
  and env set (`ANCHOR_PROVIDER_URL`, `ANCHOR_WALLET`).
- App running: `./dev.sh` → open http://localhost:5173.
- Two tabs handy: the app, and Solana Explorer (devnet).

---

## 0:00–0:35 — The problem (hook)

> "Prediction markets live or die on settlement. Most on-chain markets cheat here: a
> relayer posts the score, or an admin flips a switch, or the market logic runs
> off-chain. That's a trust hole where the money is."

Show the README's comparison table (Read-only verify / Relayer / Off-chain / **ProofBook**).

> "ProofBook closes it. Funds are escrowed on-chain, and payout is released **only if
> TxLINE's oracle verifies a cryptographic proof of the result — on-chain, inside the
> transaction.** No relayer. And one program does it for every market type."

## 0:35–1:00 — How it works (10-second mental model)

Show the About page's three-step loop (Escrow → Proof-gated CPI settlement → Payout).

> "Each market freezes a predicate — like home minus away greater than zero — and the
> TxLINE stat keys it needs. At full time, anyone submits the Merkle proof; the program
> CPIs into TxLINE's oracle, which checks the proof against its own on-chain root. A
> forged proof can't return true, so the transaction reverts."

## 1:00–2:30 — The money shot (`npm run e2e`)  ← the most important 90 seconds

Run it live (or pre-record and narrate):

```bash
npm run e2e -- --proof proofs/17926686-884.json --recipe 1x2
```

Narrate the printed steps as they appear:
> "It creates a market, places a winning and a losing bet…"
> "…then submits a **tampered** proof — watch — **rejected on-chain**. The oracle won't
> validate a corrupted Merkle root."
> "…then the **real** proof settles it via the oracle CPI — 'Draw' — and the winner
> claims the whole pool. 150 USDC. Every step asserted."

Cut to Explorer on the settlement tx **that this `e2e` run just printed** — a fresh signature every
run, which is the durable way to show it live (the older example `2eaWScYq…` may have aged out of
public devnet RPC history). **Expand "Inner Instructions"** — point at instruction #1.1, the CPI from
ProofBook (`7XQv…DbQ1`) into the TxLINE oracle (`6pW6…yP2J`) `validate_stat_v2`.

> "That inner instruction is the whole thesis: our program calls the oracle, the oracle
> verifies the Merkle proof against its own on-chain root and returns a boolean, and the
> payout is gated on it — settlement is a proof verification, on-chain, inside the transaction."

*(The README's "Anatomy of the settlement transaction" has this exact breakdown if you want it on a slide.)*

## 2:30–2:55 — The reorder attack (the bug we caught + fixed)

Run the adversarial regression:

```bash
npm run verify:reorder -- --proof proofs/17926686-884.json --recipe 1x2
```

> "Here's a subtler attack. The e2e fraud test corrupts the Merkle root. But what if you
> submit the **genuine** proof leaves — each individually valid — just **reordered**? Our
> predicates read stats by position, so reordering could settle the wrong outcome and drain
> the pool. We caught this in an adversarial self-audit and fixed it: stats are now bound to
> the market's keys **positionally**."

Point at the two printed lines:
> "**ATTACK REJECTED** — the reordered proof reverts on-chain with `StatKeyMismatch`.
> **CONTROL PASSED** — the same leaves in the correct order are accepted. The check fires
> before outcome evaluation, so even a symmetric fixture proves it."

*(Optional one-liner: "The full triage is in `docs/audit-findings.md` — we're transparent
about what we found and what's still a known limitation.")*

**Extra credibility (optional, for a technical judge — one line each):** we ship four more
adversarial on-chain checks: `verify:finality` (the finality floor rejects an under-final proof),
`verify:permissionless` (wrong-outcome claims revert, and an unrelated stranger can settle),
`verify:recipe` (one proof settles three market types — 1X2, O/U, clean-sheet — proving generality).
Mention them; the README has the full table.

## 2:55–4:00 — The app (wallet-free walkthrough)

1. **Markets grid** — "Real markets, read straight from the program on devnet." Show the
   two Open markets (Home/Draw/Away, Over/Under 2.5) with live odds bars and pools, and the
   Settled one. Toggle the Open/Settled filter.
2. **Market detail** — open Home/Draw/Away. "Live score comes from TxLINE through our proxy —
   the API token never touches the browser." Show the odds strip and the bet ticket
   (potential parimutuel payout updates as you type an amount). *(No need to connect a wallet.)*
3. **Proof Inspector** — open the settled market → "View proof receipt." This is the
   centerpiece:
   > "This is the actual TxLINE Merkle proof that settled the market. The proven stats —
   > home 1, away 1. Each leaf's path up through its siblings to the event sub-tree root,
   > then up to TxLINE's daily on-chain root. And 'Verified on-chain', linking to the
   > settled market on Explorer. No trusted oracle — an auditable receipt."

## 4:00–4:30 — Close

> "One Anchor program, settling every market type trustlessly by cryptographic proof —
> deployed on devnet, proven end-to-end, and it rejects fraud in the same breath. That's
> ProofBook."

Show: program id `7XQvEVXgvEEQDVBsRDVPq1t6KAM6R1KhkjS8PWJ9DbQ1`, the public repo URL.

---

## Fallback if you'd rather not run e2e live

Pre-record the `npm run e2e` terminal once and drop it in at 1:00–2:30. Everything else is
just clicking through the running app. The e2e transcript + the Explorer tx are the two
things a judge most wants to see; make sure both are on screen.

## Hard requirements checklist (say/show each)
- [ ] Problem + the trust gap it closes
- [ ] Live app walkthrough
- [ ] `npm run e2e` settlement resolving on-chain against a real Merkle proof (+ fraud reject)
- [ ] `npm run verify:reorder` reorder-attack rejected on-chain (`StatKeyMismatch`) — the critical fix
- [ ] Deployed program id + public repo URL on screen
