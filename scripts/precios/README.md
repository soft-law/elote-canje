# Prices

CoinGecko decides which assets can be prizes, how many tokens a voucher is worth, and what the desk pays in an exchange. These scripts fetch, check and prepare those numbers.

## How Coingecko API is used

| Endpoint | Access | What its numbers decide |
|---|---|---|
| `/simple/price` (`precision=full`, `include_last_updated_at`) | keyless | The price posted on-chain: tokens per voucher when the desk is armed, and tokens paid by `cambiar`. `last_updated_at` decides whether the price is fresh enough to post. |
| `/derivatives?rwa_ids=` | keyless | A stock's reference: the median `index` of up to 9 large perpetual markets. Gives the token's premium or discount, which can block `cambiar`. |
| `/coins/markets` | keyless | Screening: 24h volume, and a minimum age from the oldest all-time high or low. |
| `/coins/list?include_platform=true` | keyless | Screening: the CoinGecko id must point to the mainnet mint in `activos.json`. |
| `/onchain/networks/solana/tokens/multi/{mints}` | Demo or Pro key | Liquidity, for screening and for the on-chain liquidity floor. |
| `/onchain/networks/solana/tokens/{mint}/info` | Demo or Pro key | Screening: share of supply held by the top 10 wallets. |

Decimals and mint/freeze authority come from a read-only Solana mainnet RPC call, not from CoinGecko.

**The reference is a proxy.** No CoinGecko endpoint found gives the official share price; `/rwas/*` is documented as the tokenized market only. When the stock market is closed, each exchange builds its index its own way.

**No floats.** Prices are read from the JSON text (`1.93e-06` becomes 193 x 10^-8) and stay `bigint`.

**Scaled stock tokens.** CoinGecko prices one displayed token, not 10^decimals raw units. The measurements are in `cotizar.ts`.

## Setup

```sh
(cd ../.. && bun install)        # the Solana packages
bun install
cp .env.example .env            # optional: works without a key
bun test
bun seleccionar.ts              # writes seleccion/<date>-<plan>.json and .md
bun alimentador.ts --dry-run --once
```

| `COINGECKO_PLAN` | Host | Header |
|---|---|---|
| `keyless` (default without a key) | `api.coingecko.com` | none |
| `demo` | `api.coingecko.com` | `x-cg-demo-api-key` |
| `pro` (also for Analyst) | `pro-api.coingecko.com` | `x-cg-pro-api-key` |

The key stays on the machine that runs the feeder. It never goes to the browser or the repo.

## Screening limits

Our own cut-offs, set in `seleccionar.ts`. An asset with missing data is PROVISIONAL, never PASS.

| | Liquidity | 24h volume | Age | Top 10 wallets | Mint/freeze authority |
|---|---|---|---|---|---|
| Memecoin | 1M USD or more | 3M USD or more | 180 days or more | 60% or less | none |
| Stock token | 500k USD or more | 1M USD or more | 180 days or more | not used | expected, noted only |

## Feeder

```sh
ALIMENTADOR_KEYPAIR=feeder.json bun alimentador.ts --once --dry-run   # simulates each post
ALIMENTADOR_KEYPAIR=feeder.json bun alimentador.ts --intervalo=600    # posts every 10 minutes
bun alimentador.ts --estado                                           # daily check, no key needed
```

It reads each token's `Activo` account and applies the program's own rules before posting: exponent, price bounds, maximum age, and the band around the hourly anchor. Tokens are matched by the mainnet mint stored on-chain. Posts that pass go in batches (up to 24 a transaction, sized from a simulation: about 9,000 CU and 120 bytes each); a refused batch is sent again one post per transaction, so a refused post does not stop the others. `--despliegues=devnet,devnet-prueba,...` feeds several desks with one CoinGecko call per round.

**Interval.** The program counts a price's age from CoinGecko's `last_updated_at`, not from the post, and refuses it after an hour. Use `--intervalo=1200` to `1800` (the maximum). The feeder starts the next cycle earlier when a posted price would otherwise be within 10 minutes of expiring, and 2 minutes after a failed read or publish.

- **A fall past the band** is refused until the band widens enough. It widens every hour.
- **A rise past the band or `max_price`** posts the highest price allowed and logs `LIMITED`, if that raises a price still in use. Otherwise it waits too.
- **A price past the absolute bounds** needs the authority: `montar mesa --recotizar`.

`--estado` prints price ages, free inventory, machine stock and the feeder's SOL, and exits 1 if something needs attention.

Exit codes: 0 all posted or unchanged, 1 some refused or limited, 2 all refused, 3 configuration, 4 read failed, 5 publish failed.

Environment: `ALIMENTADOR_KEYPAIR`, `MAQUINA` (default: `despliegues/<network>.json`), `SOLANA_RPC_URL` (default: devnet), `RED_LOCAL=1` for a local network. A dry run without a key does not read the chain: it uses a 10-minute age limit.

## Attribution in the UI

From CoinGecko's [attribution guide](https://brand.coingecko.com/resources/attribution-guide): visible, next to the data, with a link. Use one of its texts as written:

```html
Price data by <a href="https://www.coingecko.com">CoinGecko</a>
```

The other accepted texts are "Data provided by CoinGecko", "Source: CoinGecko" and "Powered by CoinGecko API". Next to on-chain data such as liquidity or holders, use "Powered by [CoinGecko API](https://www.coingecko.com/en/api)" or "On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com)". Do not suggest a partnership or endorsement.
