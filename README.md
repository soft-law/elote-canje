# Elote

**Live app: https://www.elote.baby/app/gacha** (Solana devnet, test tokens only)

Elote is a Mexican gacha on Solana: you spin a pirinola and win a Mexican bottle or a voucher for a memecoin or a tokenized stock. A bottle voucher can be sold for test USDC, or exchanged at the desk for one of 18 tokens that a CoinGecko screen chose, at the CoinGecko price posted on chain.

Built for the Superteam × CoinGecko "Long Tail" hackathon, Consumer Apps track. This repo holds the exchange desk (`elote_canje`), its client, the CoinGecko scripts and the price feeder. What is new since 1 December is listed [below](#what-was-built-since-1-december-2026).

![The fair: a 3D market you walk through as an elote; each stand opens its own screen](docs/img/fair.png)

## Play it in 2 minutes

### On the web

The app opens on a fair you walk through (https://www.elote.baby/app). Each stand opens its screen as a panel: the gacha, the multiplier tables of 5, 15 and 50 test USDC (`/app?stand=table-5`, `table-15`, `table-50`), and the exchange stand with CoinGecko's market data and the 18 assets. Every machine plays with the same test USDC.

1. Open https://www.elote.baby/app/gacha (or walk to a stand) and press **Connect wallet**. Pick Phantom, Solflare or Backpack set to devnet, or **Continue with email**, which gives you a Solana wallet held by Privy. Devnet asks for no identity check.
2. You need a little devnet SOL for fees (about 0.01 per spin). The page links to https://faucet.solana.com.
3. Get 150 test USDC from the desk's faucet (once every 8 hours, from the test-money panel). One claim plays every machine.
4. Choose 1, 3 or 5 spins and press **Spin once** (or the 3 or 5 version). The draw uses MagicBlock's verifiable randomness. The 3D stage shows the face that lands up. Claim the prize.
5. Use the prize:
   - a **token voucher** (BONK, WIF, NVIDIA) pays its tokens;
   - a **bottle voucher** can be sold for test USDC, or exchanged for a token at the price posted on chain. "Price data by CoinGecko" and the time of that price are shown next to it.
6. Each sale or exchange earns points. On the 15 USDC machines 300 points pay for a spin.

![The exchange stand: CoinGecko's market mood and the 18 assets a prize can become](docs/img/exchange-board.png)

![What each face holds: six prizes, odds, and the live value of each token voucher](docs/img/prizes.png)

TODO (owner): video link, up to 3 minutes: `<YouTube / Loom / X link>`

### From the terminal

You need [bun](https://bun.sh) 1.3 and about 0.05 devnet SOL. No key or `.env` is needed.

```sh
bun install
export MONTAJE=feria-mixta              # the mixed machine the web plays; feria-5, feria-15 or feria-50 for a multiplier table
bun scripts/jugar.ts cartera            # creates a throwaway wallet in keys/jugador.json, prints its address
# get devnet SOL for that address at https://faucet.solana.com
bun scripts/jugar.ts grifo              # 150 test USDC
bun scripts/jugar.ts tirar 5            # 5 spins for 75 test USDC: pay, draw, claim
bun scripts/jugar.ts estado             # balances, posted prices, your vouchers numbered
bun scripts/jugar.ts cobrar 1           # a token voucher for its tokens
bun scripts/jugar.ts vender 1           # a bottle voucher for test USDC
bun scripts/jugar.ts cambiar 1 TSLAx    # a bottle voucher for any of the 18 exchange tokens (estado lists them)
bun scripts/jugar.ts acreditar          # points for your sales and exchanges
bun scripts/jugar.ts puntos             # your points
bun scripts/jugar.ts tirar-con-puntos 1 # a spin for 300 points
```

Add `--dry-run` to any command to simulate it. Each command prints its Explorer link and your new balances. Vouchers renumber as you use them, so check `estado`. 28 of every 99 prizes are bottles; if you got none, spin again. If `tirar` stops halfway, run it again: it continues the same pack. The terminal plays on Solana's base layer, without the rollup. Without `MONTAJE` the commands play the main machine as it was until 15 Dec, on its own test USDC.

## How CoinGecko API is used

CoinGecko decides which tokens the desk may pay with, how many tokens a voucher is worth, and what an exchange pays. Without it the desk cannot open or exchange anything.

| Endpoint | Where | What it decides |
|---|---|---|
| `/coins/markets?category=solana-meme-coins` | [seleccionar.ts](scripts/precios/seleccionar.ts) | Screening candidates: the 80 largest Solana memecoins by market cap |
| `/rwas/markets` | [seleccionar.ts](scripts/precios/seleccionar.ts) | Screening candidates: the 80 largest tokenized stocks, ETFs and commodities |
| `/rwas/{id}?tokens=true` | [seleccionar.ts](scripts/precios/seleccionar.ts) | Which of those have a Solana token, and who issues it |
| `/coins/list?include_platform=true` | [seleccionar.ts](scripts/precios/seleccionar.ts) | The CoinGecko id must point to the same Solana mint |
| `/coins/markets?ids=` | [seleccionar.ts](scripts/precios/seleccionar.ts) | 24h volume, and a minimum age from the oldest all-time high or low date |
| `/onchain/networks/solana/tokens/multi/{mints}` | [seleccionar.ts](scripts/precios/seleccionar.ts), [alimentador.ts](scripts/precios/alimentador.ts) | Liquidity, for the screen; also posted on chain with each price |
| `/onchain/networks/solana/tokens/{mint}/info` | [seleccionar.ts](scripts/precios/seleccionar.ts) | Share of supply held by the 10 largest wallets |
| `/simple/price` (`precision=full`, `include_last_updated_at`) | [alimentador.ts](scripts/precios/alimentador.ts), [montar.ts](scripts/montar/montar.ts) | The price posted on chain. At setup it also sets how many tokens each token voucher pays and each token's price bounds |
| `/derivatives?rwa_ids=` (perpetuals) | [alimentador.ts](scripts/precios/alimentador.ts) | A stock token's reference price: the median index of up to 9 perpetual markets, posted next to its price |

All calls go through one client, [coingecko.ts](scripts/precios/coingecko.ts). A local rehearsal, [ensayo.ts](scripts/ensayo/ensayo.ts), also reads `/simple/price` directly. This repo calls no other endpoint, and no key-check endpoint either.

**The screen.** On 9 December it looked at 133 candidates: 17 passed, 7 had missing data, 109 failed. The desk pays in 18 of them: the 17 that passed, plus NVIDIA, which was already live and is kept under review. Our thresholds, in [seleccionar.ts](scripts/precios/seleccionar.ts):

| | Liquidity | 24h volume | Age | Top 10 wallets | Mint / freeze authority |
|---|---|---|---|---|---|
| Memecoin | 1M USD or more | 3M USD or more | 180 days or more | 60% or less | none |
| Stock or gold token | 500k USD or more | 1M USD or more | 180 days or more | not used | expected, noted |

Political memecoins come last: they are used only if too few other memecoins pass. The result is in [scripts/precios/seleccion/](scripts/precios/seleccion/2026-12-09-pro.md).

**Pricing the prizes.** A token voucher pays a fixed amount, set at setup from its value and the live price (5 USDC of BONK was about 2.6 million BONK). The web shows each voucher's value now and the average return of a spin, all from prices read from the chain.

**The on-chain price.** A feeder posts CoinGecko's price to every desk. The program computes the exchange from it. It refuses a price more than one hour old, counted from CoinGecko's `last_updated_at`, and a jump outside an hourly band. The feeder runs about every 20 minutes on GitHub Actions: each run posts, waits 18 minutes and starts the next, because GitHub's own schedule fired only once on 14 December ([docs/feeder-actions.md](docs/feeder-actions.md)).

The API key stays on the machine that runs the scripts and on the web's server. It never goes to the browser or into this repo. The desk's prices on the web are read from the chain. The web's market panels (the exchange stand, each asset's sheet, hidden gems, the profile) call CoinGecko through the web's own server functions (`/api/market`, `/api/mood`, `/api/asset`, `/api/gems`, `/api/prices`, `/api/treasury`, `/api/wallet`), which hold the key server-side; that code is in the separate web repository.

Attribution, wherever a price is shown: "Price data by [CoinGecko](https://www.coingecko.com)".

More detail: [scripts/precios/README.md](scripts/precios/README.md).

## How Solana is used

- **The desk program, `elote_canje`** ([`EA362KCPju8xNGGXER9L6XSrF1o1Zswm6UfQQsU4QqJm`](https://explorer.solana.com/address/EA362KCPju8xNGGXER9L6XSrF1o1Zswm6UfQQsU4QqJm?cluster=devnet), Anchor; devnet runs commit `8bdb6c0` since 14 Dec, built for sBPF v3). It holds every prize in program-owned vaults. Opening a machine and reserving every prize is one transaction: if a vault is short, the machine does not open. Its exits are `cobrar` (a token voucher for its tokens), `vender` (a bottle voucher for USDC) and `cambiar` (a bottle voucher for a token at the posted price). `post_price` takes the feeder's prices. All instructions are listed [below](#instructions).
- **The gacha program** ([`2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis`](https://explorer.solana.com/address/2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis?cluster=devnet)) sells spins and draws prizes with **MagicBlock VRF**. A pull can move into a **MagicBlock ephemeral rollup** for the draw and come back to the base layer. The web follows it there through MagicBlock's router. This repo calls the gacha from outside. The gacha's one change in December is a guard: its rollup validator cannot be changed while a machine is open (upgraded on 15 Dec, now built for sBPF v3; [galeon-delote](https://github.com/soft-law/galeon-delote)).
- **Vouchers are Metaplex Core assets.** They can be transferred; whoever holds one can use it. The desk burns the voucher and pays in the same transaction.
- **Token-2022 stock tokens.** The test stock mints have the same issuer powers as a real xStock: permanent delegate, pause and scaled amounts. The desk checks each mint's extensions when it registers it. Memecoin, gold and USDC test mints use classic SPL Token, as their real ones do.
- **Points on chain.** `Puntos` accounts hold each player's points. Each point held is backed by test USDC reserved in the desk's vault. `tirar_con_puntos` pays a spin by calling the gacha's own `buy_pull` with the player's signature.
- **v1 transactions.** The feeder posts 18 prices in one transaction (about 163,000 CU, 2,370 bytes).

Desks on devnet (every address is in [despliegues/](despliegues/)):

| Desk | Machine | Ticket | Prizes |
|---|---|---|---|
| **mixed, on the web** (`/app/gacha`) | [`7SaA6W…Zx6f`](https://explorer.solana.com/address/7SaA6WhNC2kizs5fERnxcV1cwuhnR32jEG9p9DMQZx6f?cluster=devnet), `devnet-feria-mixta.json` | 15 test USDC | BONK, WIF and NVIDIA vouchers, three bottles; sold at 85%, exchanged at 88%; 990 pieces |
| **the fair's multipliers, on the web** (tables 5, 15, 50) | `devnet-feria-5.json`, `devnet-feria-15.json`, `devnet-feria-50.json` | 5, 15 and 50 test USDC | six value vouchers at 0.7x to 3x the ticket; sold at 95%, exchanged at 97% |
| main until 15 Dec | [`HXFs9z…hAdf`](https://explorer.solana.com/address/HXFs9zrFNWfMDz8B2TNZoKSMas4pwkdenMKTKfQ7hAdf?cluster=devnet), `devnet.json` | 15 test USDC | the same prizes as the mixed machine, on its own test USDC; its vouchers still settle at its desk |
| multiplier | `devnet-multi.json` | 15 test USDC | six value vouchers at 0.7x to 3x the ticket; sold at 95%, exchanged at 97% |
| multiplier, small and large | `devnet-multi-5.json`, `devnet-multi-50.json` | 5 and 50 test USDC | the same |
| trial | `devnet-prueba.json` | 15 test USDC | a small copy of the main machine |

The four machines on the web share ONE test USDC (`4X4EEJDP…4rDG`). A machine's USDC is fixed when it is created, so the mixed machine is a new one with the old main machine's prizes; its reserve came from the authority's balance, because the faucet already held that mint. All of them pay in the same 18 tokens. To play a multiplier machine from the terminal, put `MONTAJE=multi` (or `multi-5`, `multi-50`, or the fair's `feria-5`, `feria-15`, `feria-50`, `feria-mixta`) in front of the `jugar` commands.

![The 3D spin stage after a top prize](docs/img/spin-stage.png)

*The 3D spin stage after a level-6 prize. Captured from the web app's development build with a test pull, in Spanish. On the live site it opens after a spin with a connected wallet.*

## What was built since 1 December 2026

**This repo, all of it.** The first commit is from 8 December.

- **8 Dec.** CoinGecko client, screening and feeder (dry run). The `elote_canje` desk program and its tests: vaults, reserves, the three exits, price posts with bounds, age and an hourly band, the pause, the devnet faucet. The TypeScript client. Setup, player and rehearsal scripts. The main machine on devnet.
- **9 Dec.** Exchange into gold, the S&P 500 and Tesla. Points: earn on every sale or exchange, a boost, a spin paid with points. A rehearsal of the points upgrade against forked devnet. A review pass with more tests.
- **10 Dec.** The screen over CoinGecko's own lists (memecoin category, tokenized assets with a Solana mint) using the Analyst key. 12 more tokens registered and funded, 18 in all. A feeder that posts in batches and serves several desks with one CoinGecko call. Three multiplier machines with tickets of 5, 15 and 50 test USDC. A suggested token for each value voucher, derived from the draw's randomness. An export of every desk for the web.
- **11 Dec.** The feeder's GitHub Actions workflow, this README, the screenshots and the submission texts.
- **13 Dec.** Fix: the points boost applies only to a credit its owner sends herself (a test written first, failing on the old code).
- **14 Dec.** The fair: three multiplier machines (5, 15 and 50 test USDC) on ONE shared test USDC, so a single faucet claim plays all of them. `liberar` frees a reserve no exit can claim any more (a product past its sale window, a voucher burned elsewhere). The desk's authority can change hands in two steps, for instance to a multisig. A test that the new build takes over the deployed one's accounts in place. The desk upgraded on devnet and `init_era` sent right after (`scripts/era.ts`).
- **15 Dec.** The gacha upgraded on devnet with its validator guard, after a v3 copy was played through the rollup under a throwaway program id. The main machine's prizes moved to the shared test USDC (a new machine, since a machine's USDC is fixed at creation); the web now plays it. The feeder chains its own runs.

**The web app** (https://www.elote.baby). Its code is a separate private repository and is not part of this submission, which is the Solana programs. For context, 228 commits on its main branch since 1 December, 00:00 UTC:

- **1 Dec.** The 3D pirinola game with procedural sound on one WebGL stage, replacing the barrel. The Mexican gacha at `/app/gacha`: prize cards on the pirinola's faces, packs of 3 or 5, a moment at each step of the draw.
- **2 to 4 Dec.** Fair-style art for the prize claim. A new landing page with 3D bottles and the pirinola. The app reduced to Finance, Commerce and Account.
- **8 Dec.** The desk screens: the page reads the desk and lets a player collect, sell or exchange a voucher and use the faucet. "Price data by CoinGecko" next to every price. Token vouchers never offer "ask for delivery".
- **9 Dec.** Reads that retry by themselves. The 1/3/5 spin choice. Exchange into gold, the S&P 500 and Tesla. Points in the game: earn with a swap, pay a spin, the boost. The full-screen 3D spin stage.
- **10 Dec.** Points inside the spin stage. All of it merged and live.
- **13 Dec.** The home becomes a fair: a stands list, an accessible fallback and stills for slow devices. Finance becomes Exportation; what an investor holds is a ticket.
- **14 Dec.** The 3D fair: living elotes, a bounded plaza, day and night, sound; every page opens as a panel over the scene. The exchange board (the market's mood), each asset's full CoinGecko sheet, a hidden gems stand and a profile, through the web's server routes. The desk client of `8bdb6c0`.
- **15 Dec.** The multiplier tables of 5, 15 and 50 at the fair, their faucet, and the mixed machine on the shared test USDC.

## What existed before 1 December

- **The gacha program** (`2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis`, GPL-3.0): selling spins, the VRF draw, the ephemeral rollup, claiming a prize as a Metaplex Core asset, and its own `redeem`. Built for MagicBlock Blitz v10 (November). This repo calls it from outside; its only December change is the validator guard above.
- **The web app** (first commit 11 October): the site, sign-in, the Finance side, and the first gacha flow (buy, draw, claim, redeem) with 2D reveals, for the bottles-only machine ([elote.baby/app/gacha/3](https://www.elote.baby/app/gacha/3)). That machine sells bottles only: no CoinGecko data and no desk.
- The 3D models of the bottles, the cobs and the pirinola (files added 30 November).

![The older bottles-only machine](docs/img/bottles.png)

*The bottles-only machine. The machine is from before December; the 3D pirinola it now shows is from 1 December. It has no desk and no prices.*

## Run it from a clean clone

You need [bun](https://bun.sh) 1.3 and git. Node 22 and npm only for the client's own tests. Nothing here needs a key.

```sh
git clone TODO-public-repo-url elote && cd elote
bun install --frozen-lockfile
bun test scripts                                   # 83 tests: CoinGecko parsing, screening, feeder, setup math
bun run tipos                                      # typecheck
bun scripts/precios/alimentador.ts --estado        # read-only: every price on the main desk, its age, free inventory, stock
bun scripts/precios/alimentador.ts --once --dry-run   # fetches CoinGecko prices (keyless), prints what it would post
(cd client && npm ci && npm test)                  # 10 client tests
```

`--estado` reads devnet and sends nothing. It exits 1 if something needs attention. To check another desk, set `MAQUINA` to its `machine` from `despliegues/`. The program's Rust tests need the gacha's binaries: `git clone https://github.com/soft-law/galeon-delote ../tequila-gacha`, then see [How to test](#how-to-test).

To use a key or your own RPC, copy [.env.example](.env.example) to `.env`. Every value is empty, and each one is explained there.

## Safety

- **Devnet only.** The scripts refuse mainnet and any network they cannot recognize as devnet or local.
- **Test tokens.** tUSDC, tBONK, tWIF, tNVDA, tTSLA and the rest are test mints we create. They have no value. They are not issued or backed by Circle, Bonk, dogwifhat, NVIDIA, Tesla, Tether, xStocks or any other issuer. Only their prices are real. No bottle is shipped.
- **No keys in the web app's code.** It never creates, reads or stores a private key. An extension wallet signs in its own window. With email sign-in, Privy holds the wallet and shows its prompt for every signature. The CoinGecko key never reaches the browser.
- **No keys in this repo.** `keys/`, `.env` and `*-keypair.json` are git-ignored. A scan of the full history for CoinGecko keys, key headers, Pinata JWTs and keypair arrays found none (11 Dec).
- **Token vouchers are never burned for delivery.** The gacha's own `redeem` burns any voucher; on a token voucher it would pay nothing. So the desk pays a token voucher only through `cobrar`, the web offers "ask for delivery" only on bottles, and `jugar.ts` never calls `redeem`.
- **Not audited.** The program has tests and a review pass, not an audit.

TODO (owner): a GIF of a real spin and an exchange, if recorded, can replace one of the screenshots above.

---

The rest of this file is the desk's reference.

## The desk

A prize is a voucher: a Metaplex Core asset that the gacha mints when the player claims. The desk burns the voucher and pays.

| Exit | Voucher | Pays | Limits |
|---|---|---|---|
| `cobrar` | a token (memecoin or tokenized stock) | its fixed amount | none: never expires, the desk cannot pause it |
| `vender` | a product (a bottle) or a value voucher | USDC, value x `vender_bps` | a window from the draw; the desk cannot pause it |
| `cambiar` | a product or a value voucher | a token worth value x `cambiar_bps` at the posted price | free inventory; pausable |

Asking for the product itself is the gacha's own `redeem`. **Never use `redeem` on a token or value voucher: it burns the voucher and pays nothing.**

`cambiar` pays with any token registered at the desk, not only those a tier promises. Tokens can be registered after arming, since `registrar_activo` does not need a draft, so the prizes, odds and reserve do not change. Scripts find them by the desk's `Activo` accounts.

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
| `Liberado` | `["liberado", asset]` | empty: `liberar` already freed that voucher's reserve; never closed |
| `Era` | `["era"]` | one for the program: when the build with `liberar` went live |
| `Traspaso` | `["traspaso", mesa]` | the key proposed as the desk's next authority; closed when accepted or cancelled |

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
| `liberar` | anyone | frees, once per voucher, a reserve no exit can claim any more: a product past its sale window, or a voucher burned outside the desk |
| `init_era` | anyone, once | records when `liberar` went live. Send it right after the upgrade: a `cambiar` past its window that lands in between keeps its reserve locked for good. `bun scripts/era.ts` sends it; sent on devnet on 14 Dec 2026, right after the upgrade to `8bdb6c0` |
| `proponer_autoridad`, `cancelar_traspaso` | authority | names the desk's next authority, or withdraws the proposal |
| `aceptar_autoridad` | the proposed key | becomes the desk's authority. Only the desk moves: the gacha machine (seller, prices, open and close, validator) stays with its own key. Arm first: `armar` needs the desk's authority and the gacha's `open` the machine's, which `montar abrir` signs with one key |
| `grifo` | anyone | 150 test USDC per wallet every 8 hours. Only in builds with the `devnet-grifo` feature |
| `init_puntos`, `configurar_puntos` | authority | open points (only swaps from then on earn); change rates, prices, budget and the switch, never the value of a point |
| `acreditar` | anyone | the points of one `vender` or `cambiar` receipt, once, to its owner, backed out of free USDC; her boost only when she pays it herself |
| `comprar_boost` | the player | 10 points: double points on the next swap she credits herself, at most 2/3 of that swap's spread |
| `tirar_con_puntos` | the player | a pack for 300 points a pull: the desk pays the ticket into her USDC account and calls the gacha's own `buy_pull` with her signature; her balance must end where it started |

## Invariants

1. **Every promise is backed.** After each instruction a vault holds at least its `reserved`, and `reserved` is exactly what the units that can still claim it are owed. A voucher's reserve is freed once: by `cobrar`, by `vender`, by a `cambiar` inside the sale window, or by `liberar`. The test harness checks both after every transaction. The exception is a token issuer taking tokens from the vault (below).
2. **Free inventory is computed, never stored**: vault balance minus `reserved`. A donation can only add to it. `cambiar` and `retirar` spend nothing else.
3. **A voucher settles once.** It is burned with its owner's signature and its `Recibo` stays forever.
4. **All or nothing.** If the token transfer fails, for instance because the issuer paused the mint, the voucher is intact.
5. **Payouts round down.** No float arithmetic.
6. **Every point is backed.** Each point held keeps 0.05 USDC in the USDC `reserved`: USDC `reserved` = what unsettled vouchers are owed + `PuntosMesa.respaldo`, and `respaldo` = points held x 0.05. Points are never paid out; spending them releases exactly what a pull costs.

Decisions behind them:

- **Arm after opening, in the same transaction.** The gacha lets its authority change tiers while a machine is a draft, so `armar` refuses a draft. Send the gacha's `open` and `armar` together: if a vault is short, the machine does not open.
- **`liberar` frees what no exit can claim.** A product whose window closed can no longer be sold, so anyone may free its USDC; the voucher keeps `cambiar`. A voucher burned outside the desk (the gacha's `redeem`, or Core directly) has no exit left, so its USDC or its tokens are freed and its unit counts as settled. The `Liberado` account makes it once per voucher: 8 bytes that stay for good, their rent (about 0.00095 SOL) paid by whoever sends it, in practice the authority, who gets the freed inventory. A live voucher freed this way is not counted as settled until it is exchanged. A token voucher that is alive never frees: `cobrar` has no expiry.
- **`cambiar` releases the USDC** reserved for that voucher only while its sale window is open. After the window it frees nothing, because it cannot see whether `liberar` already did; `liberar` then frees it, before or after the `cambiar`.
- **Receipts from before `liberar`.** Earlier builds freed the USDC on every `cambiar`. `Era` holds when this build went live, and a late `cambiar` receipt older than that is refused by `liberar`.
- **Still locked: units never claimed or never sold.** A prize drawn but not claimed keeps its reserve, since it can still be claimed. So does the stock a closed machine did not sell: the gacha lets a closed machine open again.
- **The sale window is counted from `Pull.fulfilled_at`**, which the rollup's commit writes. `vender` already trusted it; `liberar` now also frees money on it.
- **Token vouchers cannot be sold for USDC or exchanged**, so an old price cannot be played against the desk.

## Prices

`price` is USD per 10^decimals **raw** units, times 10^-`expo` (fixed per token, -15 to 0). CoinGecko prices one displayed token, so for a scaled mint the feeder multiplies by the mint's multiplier and posts the multiplier's bits. If the multiplier changes, `cambiar` refuses until the next post.

A post must be inside the absolute bounds, newer than the last one and no older than `max_age_secs` (3,600 s on every desk). It must also be inside the band: `max_jump_bps` around an anchor price that is renewed every hour. If no post is accepted, from the second hour the band widens by `max_jump_bps` each hour. So a real crash past the band recovers alone, with no authority key online. With 30% per hour any fall is accepted within 4 hours, with 15% within 7. Until then `cambiar` refuses. A price outside the absolute bounds always needs the authority.

`min_liquidity_usd` and `max_premium_bps` are off at 0.

**If the feeder key leaks**, the thief can make `cambiar` pay too many tokens. With a 30% band they post 0.7x the real price at once, 0.49x within the hour, and another 0.7x every hour, down to `min_price`. The real feeder does not correct it: the real price is by then outside the band. At `min_price` the limit is the free inventory. They cannot touch reserved tokens, `retirar`, `cobrar` or `vender`. So keep `min_price` tight and, on mainnet, keep little free inventory. Respond in this order:

1. One transaction: `pausar`, `configurar_mesa` with a new feeder, and `configurar_activo` on every asset, which drops the thief's prices. `ALIMENTADOR=<new address> bun scripts/montar/montar.ts emergencia`
2. Post prices with the new key. `montar fondear` gives it SOL, then `alimentador --once`.
3. Unpause: `montar reanudar`.

**Free inventory: devnet and mainnet need opposites.** On devnet it is 100,000 USD per token, because the tokens cost nothing and someone farming the faucet could empty a small one. On mainnet it must be small: it is the most a leaked key can take.

**A rise past the limits.** The feeder posts the highest price the program accepts, so nobody keeps exchanging at the old cheap one. It does this only to raise a price still in use. Repeating it, or doing it over a stale price, would keep `cambiar` open too cheap; instead the price expires within the hour and `cambiar` closes.

## What you trust

- **The authority**: the gacha machine's authority when the desk is opened; it can hand the desk to another key in two steps (`proponer_autoridad`, then the new key signs `aceptar_autoridad`), for instance to a multisig. The machine's own authority and seller in the gacha cannot change. It sets the terms before arming. Afterwards it can pause `cambiar` and change price limits, but not stop `cobrar` or `vender`, nor withdraw what is reserved. Whoever holds the program's upgrade key can change everything.
- **Token issuers**: tokenized stocks come with a permanent delegate and a pause, so an issuer can take or freeze the vault's tokens. `cobrar` keeps paying while tokens last. Mints are checked once, at registration: an issuer who later sets a transfer hook stops the payouts, like a pause.
- **The gacha and its rollup validator**: they decide who won what. The desk checks that a pull's address belongs to its machine, not how its prizes were drawn. It reads the gacha's accounts at fixed offsets, pinned by `tests/layout.rs`; an upgrade that moves them needs a new desk build.

Mints with transfer fees, an active transfer hook, interest, a close authority or any extension not on the list in `src/mint.rs` are refused.

## Before mainnet

- **Stuck reserves.** `liberar` frees a product past its window and a voucher burned elsewhere. A prize never claimed and a closed machine's unsold stock stay reserved.
- **`redeem` on a token voucher.** The gacha's `redeem` burns any voucher, token vouchers included. The desk then pays nothing.
- **Reroll timing.** If a drawn tier runs out before the claim, the gacha draws again from the stock left at that moment. So the order and time of claims can change a prize.
- **Fixed prizes, fixed ticket.** Token amounts are set at arming and the ticket price does not follow the market. If a token rises enough, the remaining prizes are worth more than the tickets.
- **Keys.** The desk's authority can now move to a multisig (`proponer_autoridad`, `aceptar_autoridad`), but on devnet it, the gacha machine's authority and seller, and both programs' upgrade authority are one key. The gacha machine's authority and seller cannot change. Mainnet needs a multisig and a time lock.

## Set up a machine

Every number for the main machine is in [scripts/montar/maquina4.ts](scripts/montar/maquina4.ts), with the reasons for the price bounds. Copy [.env.example](.env.example) to `.env` and fill in the keys. Each step takes `--dry-run`, which simulates and prints network, payer, accounts, amounts and cost. Steps already done are skipped.

```sh
bun scripts/montar/montar.ts mints      # the test tokens
bun scripts/montar/montar.ts mesa       # machine (draft), desk, assets, tiers
bun scripts/montar/montar.ts fondear    # what the vouchers promise, free inventory, SOL for the feeder
bun scripts/precios/alimentador.ts --once
bun scripts/montar/montar.ts abrir      # one transaction: open, arm, hand the test USDC to the faucet
bun scripts/precios/alimentador.ts --intervalo=1200 --despliegues=devnet,devnet-prueba,devnet-multi,devnet-multi-5,devnet-multi-50,devnet-feria-5,devnet-feria-15,devnet-feria-50,devnet-feria-mixta   # keep it running
bun scripts/precios/alimentador.ts --estado           # the daily check
bun scripts/montar/montar.ts puntos     # opens points and backs them with the authority's test USDC (PUNTOS_FONDEO)
```

Instead of a long-running feeder, [.github/workflows/feeder.yml](.github/workflows/feeder.yml) runs it on GitHub Actions; each run starts the next after 18 minutes: [docs/feeder-actions.md](docs/feeder-actions.md).

The scripts refuse any network but devnet or a local one, and refuse devnet while the art is a placeholder.

`MONTAJE=prueba` in front of any command uses a small trial machine instead ([prueba.ts](scripts/montar/prueba.ts)): same prizes, 99 pieces, its own mints. `MONTAJE=multi` (and `multi-prueba`, `multi-5`, `multi-50`) sets up a multiplier machine ([multi.ts](scripts/montar/multi.ts)): six value vouchers at 0.7x, 1x, 1.3x, 2x, 2.5x and 3x the ticket, sold at 95% or exchanged at 97%, with its own test USDC. `MONTAJE=feria-5`, `feria-15` and `feria-50` are the fair's multipliers on one shared test USDC: fund all three before any `abrir`, since `abrir` hands that mint to the faucet. `MONTAJE=feria-mixta` is the main machine's prizes on the same test USDC; with the mint already at the faucet, `fondear` deposits its reserve from the authority's own balance. Addresses go to `despliegues/devnet[-MONTAJE].json`.

**Exchange assets** come from a screening of CoinGecko's own lists: `bun scripts/precios/seleccionar.ts` (with the Analyst key) writes `scripts/precios/seleccion/<date>-pro.json`; `bun scripts/precios/catalogo.ts` turns its choice into `catalogo.json` and `activos.json`; `montar mints`, `mesa` and `fondear` then create one shared test mint per asset (classic or Token-2022, as the real one), register it at the desk and fund it; `bun scripts/montar/exportar.ts` writes `despliegues/activos-web.json` for the web.

**The suggested asset** of a value voucher is `activoSugerido` in the client: sha256(the pull's randomness ‖ "elote-sugerido" ‖ the voucher's index) mod the desk's exchange assets with a fresh price, ordered by the mainnet mint they mirror. It depends on which prices are fresh when it is computed.

`bun scripts/ensayo/ensayo.ts` rehearses all of this on a local [surfpool](https://docs.surfpool.run) network that forks devnet read-only. The header of that file lists what it fakes. `bun scripts/ensayo/puntos.ts` rehearses the points upgrade against the main machine as it is on devnet: extend, buffer and upgrade with the authority's own forked balance, then `montar puntos` and a player who earns, boosts and spends points.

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

## Licence

MIT, see [LICENSE](LICENSE). The gacha program it calls is GPL-3.0 and is not part of this repo.
