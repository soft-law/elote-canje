# elote_canje

The exchange desk of a gacha machine, on Solana. A prize is a voucher: a Metaplex Core asset that the gacha mints when the player claims. The desk burns the voucher and pays.

| Exit | Voucher | Pays | Limits |
|---|---|---|---|
| `cobrar` | a token (memecoin or tokenized stock) | its fixed amount | none: never expires, the desk cannot pause it |
| `vender` | a product (a bottle) | USDC, value x `vender_bps` | a window from the draw; the desk cannot pause it |
| `cambiar` | a product | a token worth value x `cambiar_bps` at the posted price | free inventory; pausable |

Asking for the product itself is the gacha's own `redeem`. Prices come from CoinGecko: see [scripts/precios](scripts/precios/README.md).

Not audited. Not deployed yet. MIT.

## Accounts

| Account | Address | Holds |
|---|---|---|
| `Mesa` | `["mesa", machine]` | authority, feeder, rates, window, armed and paused flags, terms and settled count of each tier |
| `Activo` | `["activo", mesa, mint]` | the mainnet mint it stands for, reserved amount, price, price limits. USDC is one too |
| vault | `["vault", activo]` | the tokens (classic SPL or Token-2022), owned by the `Mesa` |
| `Recibo` | `["recibo", asset]` | one settled voucher; never closed |
| `GrifoUso` | `["grifo", mint, player]` | devnet only: when a wallet last used the faucet |

## Instructions

| Instruction | Signer | What it does |
|---|---|---|
| `init_mesa` | the machine's authority, read from the gacha's account | opens the desk |
| `configurar_mesa` | authority | changes the feeder, or the rates and window before arming |
| `set_tier` | authority | what a tier is worth: `Physical { value }` or `Fungible { mint, amount }`. Before arming |
| `registrar_activo` | authority | adds a token and its vault |
| `configurar_activo` | authority | changes a token's price limits and drops its price |
| `fondear` | anyone | adds free inventory |
| `armar` | authority | reserves everything promised and freezes tiers, rates and window |
| `post_price` | feeder | posts a price |
| `pausar` | authority | stops or resumes `cambiar` |
| `retirar` | authority | takes out free inventory |
| `cobrar`, `vender`, `cambiar` | the voucher's current owner | the exits |
| `grifo` | anyone | 150 test USDC per wallet every 8 hours. Only in builds with the `devnet-grifo` feature |

## Invariants

1. **Every promise is backed.** After each instruction a vault holds at least its `reserved`, and `reserved` is exactly what the unsettled units are owed. The test harness checks both after every transaction. The exception is a token issuer taking tokens from the vault (below).
2. **Free inventory is computed, never stored**: vault balance minus `reserved`. A donation can only add to it. `cambiar` and `retirar` spend nothing else.
3. **A voucher settles once.** It is burned with its owner's signature and its `Recibo` stays forever.
4. **All or nothing.** If the token transfer fails, for instance because the issuer paused the mint, the voucher is intact.
5. **Payouts round down.** No float arithmetic.

Decisions behind them:

- **Arm after opening, in the same transaction.** The gacha lets its authority change tiers while a machine is a draft, so `armar` refuses a draft. Send the gacha's `open` and `armar` together: if a vault is short, the machine does not open.
- **Prizes that never reach the desk stay reserved.** A voucher redeemed or burned elsewhere, or a product whose window closed, keeps its reserve for good. Nothing releases it today; it locks money but never underfunds a voucher.
- **`cambiar` releases the USDC** reserved for that voucher, since it can no longer be sold.
- **Token vouchers cannot be sold for USDC or exchanged**, so an old price cannot be played against the desk.

## Prices

`price` is USD per 10^decimals **raw** units, times 10^-`expo` (fixed per token, -15 to 0). CoinGecko prices one displayed token, so for a scaled mint the feeder multiplies by the mint's multiplier and posts the multiplier's bits. If the multiplier changes, `cambiar` refuses until the next post.

A post must be inside the absolute bounds, newer than the last one and no older than `max_age_secs`. It must also be inside the band: `max_jump_bps` around an anchor price that is renewed every hour. If no post is accepted, from the second hour the band widens by `max_jump_bps` each hour. So a real crash past the band recovers alone, with no authority key online. With 30% per hour any fall is accepted within 4 hours, with 15% within 7. Until then `cambiar` refuses. A price outside the absolute bounds always needs the authority.

`min_liquidity_usd` and `max_premium_bps` are off at 0.

**If the feeder key leaks**, the thief can make `cambiar` pay too many tokens. With a 30% band they post 0.7x the real price at once, 0.49x within the hour, and another 0.7x every hour, down to `min_price`. The real feeder does not correct it: the real price is by then outside the band. At `min_price` the limit is the free inventory. They cannot touch reserved tokens, `retirar`, `cobrar` or `vender`. So keep `min_price` tight, keep little free inventory, and react with `pausar` and `configurar_mesa` (new feeder).

## What you trust

- **The authority**: sets the terms before arming. Afterwards it can pause `cambiar` and change price limits, but not stop `cobrar` or `vender`, nor withdraw what is reserved. Whoever holds the program's upgrade key can change everything.
- **Token issuers**: tokenized stocks come with a permanent delegate and a pause, so an issuer can take or freeze the vault's tokens. `cobrar` keeps paying while tokens last. Mints are checked once, at registration: an issuer who later sets a transfer hook stops the payouts, like a pause.
- **The gacha and its rollup validator**: they decide who won what. The desk checks that a pull's address belongs to its machine, not how its prizes were drawn. It reads the gacha's accounts at fixed offsets, pinned by `tests/layout.rs`; an upgrade that moves them needs a new desk build.

Mints with transfer fees, an active transfer hook, interest, a close authority or any extension not on the list in `src/mint.rs` are refused.

## Before mainnet

- **Stuck reserves.** Nothing releases the reserve of a voucher redeemed or burned elsewhere, or of a product whose window closed.
- **`redeem` on a token voucher.** The gacha's `redeem` burns any voucher, token vouchers included. The desk then pays nothing.
- **Reroll timing.** If a drawn tier runs out before the claim, the gacha draws again from the stock left at that moment. So the order and time of claims can change a prize.
- **Fixed prizes, fixed ticket.** Token amounts are set at arming and the ticket price does not follow the market. If a token rises enough, the remaining prizes are worth more than the tickets.
- **Keys.** A desk's authority cannot be changed, and the authority and the program's upgrade key are single keys. Both need rotation and a multisig.

## How to test

Rust 1.89, Solana CLI 4.1.2, Anchor 1.2.1. The tests run against the real gacha and Metaplex Core binaries, which are not in this repo. The gacha is GPL-3.0: clone it next to this folder, or set `TEQUILA_GACHA_DIR`, and run `cargo build-sbf` there. The tests read `target/deploy/tequila_gacha.so`, `idl/tequila_gacha.json` and `fixtures/mpl_core.so` from it.

```sh
# cargo test does not rebuild the program: build first
NO_DNA=1 anchor build --ignore-keys --arch v0 --tools-version v1.54 -- --features devnet-grifo
cargo test -p elote_canje --features devnet-grifo

# the build without the faucet
NO_DNA=1 cargo build-sbf --arch v0 --tools-version v1.54 --sbf-out-dir target/mainnet
ELOTE_CANJE_SO=$PWD/target/mainnet/elote_canje.so cargo test -p elote_canje

# the client
cp target/idl/elote_canje.json idl/ && cd client && npm ci && npm run generate && npm run typecheck && npm test
```

The VRF draw is the one thing the tests write by hand (the pull's tiers); buying, claiming, redeeming and burning run the real programs.

## Client

`client/` is generated with Codama for `@solana/kit` 8, plus helpers in `client/src/index.ts`: `cobrar`, `vender`, `cambiar`, `grifo`, `armar`, `cotizar`, and for the feeder `leerActivos`, `dentroDeBanda` and `publicarPrecio`. They return instructions, so the caller picks the transaction version. With the token account's creation and the compute budget, every exit fits a v0 transaction without a lookup table.
