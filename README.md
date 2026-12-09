# elote_canje

The exchange desk of a gacha machine, on Solana. A prize is a voucher: a Metaplex Core asset that the gacha mints when the player claims. The desk burns the voucher and pays.

| Exit | Voucher | Pays | Limits |
|---|---|---|---|
| `cobrar` | a token (memecoin or tokenized stock) | its fixed amount | none: never expires, the desk cannot pause it |
| `vender` | a product (a bottle) | USDC, value x `vender_bps` | a window from the draw; the desk cannot pause it |
| `cambiar` | a product | a token worth value x `cambiar_bps` at the posted price | free inventory; pausable |

Asking for the product itself is the gacha's own `redeem`. **Never use `redeem` on a BONK, WIF or NVIDIA voucher: it burns the voucher and pays nothing.** Those are for `cobrar`.

`cambiar` pays with any token registered at the desk, not only those a tier promises. Machine #4 also pays test versions of tokenized gold (XAUt0), the S&P 500 (SPYx) and Tesla (TSLAx). They were registered after arming, since `registrar_activo` does not need a draft, so the prizes, odds and reserve did not change. Scripts find them by the desk's `Activo` accounts.

**The program is not audited.** It runs on devnet: program [`EA362KCPju8xNGGXER9L6XSrF1o1Zswm6UfQQsU4QqJm`](https://explorer.solana.com/address/EA362KCPju8xNGGXER9L6XSrF1o1Zswm6UfQQsU4QqJm?cluster=devnet), machine #4 [`HXFs9zrFNWfMDz8B2TNZoKSMas4pwkdenMKTKfQ7hAdf`](https://explorer.solana.com/address/HXFs9zrFNWfMDz8B2TNZoKSMas4pwkdenMKTKfQ7hAdf?cluster=devnet); every address is in `despliegues/devnet.json`. Devnet only, with test tokens we mint ourselves: tUSDC, tBONK, tWIF, tNVDA, tXAUT, tSPY and tTSLA have no value, and are not issued or backed by Circle, Bonk, dogwifhat, NVIDIA, Tether, Tesla or xStocks. Only their prices are real. No bottles are shipped. MIT.

## Play it

You need [bun](https://bun.sh) and about 0.05 devnet SOL.

```sh
bun install
bun scripts/jugar.ts cartera            # creates a throwaway wallet, prints its address
# get devnet SOL for that address at https://faucet.solana.com
bun scripts/jugar.ts grifo              # 150 test USDC
bun scripts/jugar.ts tirar 5            # 5 pulls for 75 test USDC: pay, draw, claim
bun scripts/jugar.ts estado             # balances, posted prices, your vouchers numbered
bun scripts/jugar.ts cobrar 1           # a token voucher for its tokens
bun scripts/jugar.ts vender 1           # a product voucher for test USDC
bun scripts/jugar.ts cambiar 1 NVDAx    # a product voucher for BONK, WIF, NVDAx, XAUt0, SPYx or TSLAx (test) at the posted price
bun scripts/jugar.ts acreditar          # points for your vender and cambiar swaps: 1 per USDC of value sold, 0.8 exchanged
bun scripts/jugar.ts puntos             # your points
bun scripts/jugar.ts boost              # 10 points: double points on your next credited swap
bun scripts/jugar.ts tirar-con-puntos 1 # a pull for 300 points
```

Add `--dry-run` to any command to simulate it.

Each command prints its signature and your new balances. Vouchers renumber as you use them, so check `estado`. 28 of every 99 prizes are products; if you got none, pull again. If `tirar` stops halfway, run it again: it continues the same pack.

One pull and its exit need about 0.007 SOL at devnet's rent, `cambiar` with a new token account included. These commands stay on Solana's base layer, without the rollup.

## How Coingecko API is used

Without CoinGecko the desk cannot set its prizes or exchange anything.

1. **How much each token voucher pays.** At setup, its value divided by the live price, rounded down: 5 USDC of BONK was about 2.59 million BONK on 8 December.
2. **What `cambiar` pays.** A feeder posts CoinGecko's price on-chain. The program computes the payout from it, and refuses a price more than an hour old.
3. **The price limits** registered on-chain for each token start from CoinGecko's price.
4. **Which tokens can be prizes.** A script screens them by volume, age, liquidity and concentration of holders.
5. **The stock's reference price**, from CoinGecko's perpetual markets, is posted next to the token's price.

Endpoints and details: [scripts/precios](scripts/precios/README.md). The API key is optional, and never goes to the browser or the repo.

## How Solana is used

- **`elote_canje`** (Anchor) holds the prizes in program-owned vaults. Opening the machine and reserving every prize is one transaction: if a vault is short, the machine does not open.
- **Vouchers are Metaplex Core assets.** They can be transferred; whoever holds one can use it. The desk burns it and pays in the same transaction.
- **Classic SPL Token and Token-2022.** The stock's test mint has the same issuer powers as a real xStock: permanent delegate, pause and scaled amounts.
- **MagicBlock VRF** draws the prizes, through the gacha program.
- **Transactions v1** for every script.

## What was built from 1 December 2026

Everything in this repo: the program and its tests, the TypeScript client, the CoinGecko scripts, and the setup, player and rehearsal scripts. The first commit is from 8 December.

Built before, and not in this repo: the gacha program (`2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis`, GPL-3.0), unchanged here and called from outside.

## Accounts

| Account | Address | Holds |
|---|---|---|
| `Mesa` | `["mesa", machine]` | authority, feeder, rates, window, armed and paused flags, terms and settled count of each tier |
| `Activo` | `["activo", mesa, mint]` | the mainnet mint it stands for, reserved amount, price, price limits. USDC is one too |
| vault | `["vault", activo]` | the tokens (classic SPL or Token-2022), owned by the `Mesa` |
| `Recibo` | `["recibo", asset]` | one settled voucher; never closed |
| `GrifoUso` | `["grifo", mint, player]` | devnet only: when a wallet last used the faucet |
| `PuntosMesa` | `["puntos", mesa]` | the points' rates, price of a pull and of the boost, budget, switch; the USDC backing them; from when swaps earn |
| `Puntos` | `["puntos", mesa, player]` | a player's points, earned and spent, and her boost |
| `Acreditado` | `["acreditado", recibo]` | empty: that receipt already earned its points |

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
| `init_puntos`, `configurar_puntos` | authority | open points (only swaps from then on earn); change rates, prices, budget and the switch, never the value of a point |
| `acreditar` | anyone | the points of one `vender` or `cambiar` receipt, once, to its owner, backed out of free USDC |
| `comprar_boost` | the player | 10 points: double points on her next credited swap, at most 2/3 of that swap's spread |
| `tirar_con_puntos` | the player | a pack for 300 points a pull: the desk pays the ticket into her USDC account and calls the gacha's own `buy_pull` with her signature; her balance must end where it started |

## Invariants

1. **Every promise is backed.** After each instruction a vault holds at least its `reserved`, and `reserved` is exactly what the unsettled units are owed. The test harness checks both after every transaction. The exception is a token issuer taking tokens from the vault (below).
2. **Free inventory is computed, never stored**: vault balance minus `reserved`. A donation can only add to it. `cambiar` and `retirar` spend nothing else.
3. **A voucher settles once.** It is burned with its owner's signature and its `Recibo` stays forever.
4. **All or nothing.** If the token transfer fails, for instance because the issuer paused the mint, the voucher is intact.
5. **Payouts round down.** No float arithmetic.
6. **Every point is backed.** Each point held keeps 0.05 USDC in the USDC `reserved`: USDC `reserved` = what unsettled vouchers are owed + `PuntosMesa.respaldo`, and `respaldo` = points held x 0.05. Points are never paid out; spending them releases exactly what a pull costs.

Decisions behind them:

- **Arm after opening, in the same transaction.** The gacha lets its authority change tiers while a machine is a draft, so `armar` refuses a draft. Send the gacha's `open` and `armar` together: if a vault is short, the machine does not open.
- **Prizes that never reach the desk stay reserved.** A voucher redeemed or burned elsewhere, or a product whose window closed, keeps its reserve for good. Nothing releases it today; it locks money but never underfunds a voucher.
- **`cambiar` releases the USDC** reserved for that voucher, since it can no longer be sold.
- **Token vouchers cannot be sold for USDC or exchanged**, so an old price cannot be played against the desk.

## Prices

`price` is USD per 10^decimals **raw** units, times 10^-`expo` (fixed per token, -15 to 0). CoinGecko prices one displayed token, so for a scaled mint the feeder multiplies by the mint's multiplier and posts the multiplier's bits. If the multiplier changes, `cambiar` refuses until the next post.

A post must be inside the absolute bounds, newer than the last one and no older than `max_age_secs`. It must also be inside the band: `max_jump_bps` around an anchor price that is renewed every hour. If no post is accepted, from the second hour the band widens by `max_jump_bps` each hour. So a real crash past the band recovers alone, with no authority key online. With 30% per hour any fall is accepted within 4 hours, with 15% within 7. Until then `cambiar` refuses. A price outside the absolute bounds always needs the authority.

`min_liquidity_usd` and `max_premium_bps` are off at 0.

**If the feeder key leaks**, the thief can make `cambiar` pay too many tokens. With a 30% band they post 0.7x the real price at once, 0.49x within the hour, and another 0.7x every hour, down to `min_price`. The real feeder does not correct it: the real price is by then outside the band. At `min_price` the limit is the free inventory. They cannot touch reserved tokens, `retirar`, `cobrar` or `vender`. So keep `min_price` tight and, on mainnet, keep little free inventory. Respond in this order:

1. One transaction: `pausar`, `configurar_mesa` with a new feeder, and `configurar_activo` on every asset, which drops the thief's prices. `ALIMENTADOR=<new address> bun scripts/montar/montar.ts emergencia`
2. Post prices with the new key. `montar fondear` gives it SOL, then `alimentador --once`.
3. Unpause: `montar reanudar`.

**Free inventory: devnet and mainnet need opposites.** On devnet it is 100,000 USD per token, because the tokens cost nothing and someone farming the faucet could empty a small one. On mainnet it must be small: it is the most a leaked key can take.

**A rise past the limits.** The feeder posts the highest price the program accepts, so nobody keeps exchanging at the old cheap one. It does this only to raise a price still in use. Repeating it, or doing it over a stale price, would keep `cambiar` open too cheap; instead the price expires within the hour and `cambiar` closes.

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

## Set up a machine

Every number is in [scripts/montar/maquina4.ts](scripts/montar/maquina4.ts), with the reasons for the price bounds. Copy [.env.example](.env.example) to `.env` and fill in the keys. Each step takes `--dry-run`, which simulates and prints network, payer, accounts, amounts and cost. Steps already done are skipped.

```sh
bun scripts/montar/montar.ts mints      # the test tokens
bun scripts/montar/montar.ts mesa       # machine (draft), desk, assets, tiers
bun scripts/montar/montar.ts fondear    # what the vouchers promise, free inventory, SOL for the feeder
bun scripts/precios/alimentador.ts --once
bun scripts/montar/montar.ts abrir      # one transaction: open, arm, hand the test USDC to the faucet
COINGECKO_API_KEY=... bun scripts/precios/alimentador.ts --intervalo=1200 --despliegues=devnet,devnet-prueba,devnet-multi    # keep it running: every desk, one transaction each
bun scripts/precios/alimentador.ts --estado           # the daily check
bun scripts/montar/montar.ts puntos     # opens points and backs them with the authority's test USDC (PUNTOS_FONDEO)
```

The scripts refuse any network but devnet or a local one, and refuse devnet while the art is a placeholder.

`MONTAJE=prueba` in front of any command uses a small trial machine instead ([prueba.ts](scripts/montar/prueba.ts)): same prizes, 99 pieces, its own mints. `MONTAJE=multi` (and `multi-prueba`, `multi-5`, `multi-50`) sets up a multiplier machine ([multi.ts](scripts/montar/multi.ts)): six value vouchers at 0.7x, 1x, 1.3x, 2x, 2.5x and 3x the ticket, sold at 95% or exchanged at 97%, with its own test USDC. Addresses go to `despliegues/devnet[-MONTAJE].json`.

**Exchange assets** come from a screening of CoinGecko's own lists: `bun scripts/precios/seleccionar.ts` (with the Analyst key) writes `scripts/precios/seleccion/<date>-pro.json`; `bun scripts/precios/catalogo.ts` turns its choice into `catalogo.json` and `activos.json`; `montar mints`, `mesa` and `fondear` then create one shared test mint per asset (classic or Token-2022, as the real one), register it at the desk and fund it; `bun scripts/montar/exportar.ts` writes `despliegues/activos-web.json` for the web.

**The suggested asset** of a value voucher is `activoSugerido` in the client: sha256(the pull's randomness ‖ "elote-sugerido" ‖ the voucher's index) mod the desk's exchange assets with a fresh price, ordered by the mainnet mint they mirror. It depends on which prices are fresh when it is computed. **Never use the gacha's `redeem` on a value voucher**: it burns it and pays nothing.

`bun scripts/ensayo/ensayo.ts` rehearses all of this on a local [surfpool](https://docs.surfpool.run) network that forks devnet read-only. The header of that file lists what it fakes. `bun scripts/ensayo/puntos.ts` rehearses the points upgrade against machine #4 as it is on devnet: extend, buffer and upgrade with the authority's own forked balance, then `montar puntos` and a player who earns, boosts and spends points.

## How to test

```sh
bun install && bun test scripts && bun run tipos      # the scripts
```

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

Devnet no longer accepts new sBPF v0 to v2 programs (SIMD-0500), so the deployed binary is the same source built with `--arch v3`. LiteSVM 0.11 cannot load that one: the Rust tests use the v0 build, and `scripts/ensayo/ensayo.ts` rehearses the v3 build.

```sh
NO_DNA=1 anchor build --ignore-keys --arch v3 --tools-version v1.54 -- --features devnet-grifo   # what is on devnet
```

The VRF draw is the one thing the tests write by hand (the pull's tiers); buying, claiming, redeeming and burning run the real programs.

## Client

`client/` is generated with Codama for `@solana/kit` 8, plus helpers in `client/src/index.ts`: `cobrar`, `vender`, `cambiar`, `grifo`, `armar`, `cotizar`, and for the feeder `leerActivos`, `dentroDeBanda`, `precioTope` and `publicarPrecio`. They return instructions, so the caller picks the transaction version. With the token account's creation and the compute budget, every exit fits a v0 transaction without a lookup table.
