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

It refuses a price that is missing, zero, more than 10 minutes old, from the future, older than the last post, or too far from it (30% for memecoins, 15% for stocks). Each asset is checked on its own. After a real move past the limit, the authority runs `configurar_activo`, which clears the last price.

Exit codes: 0 all posted or unchanged, 1 some refused, 2 all refused, 3 configuration, 4 read failed, 5 publish failed.

Only `--dry-run` works for now. Publishing is wired in `main()` of `alimentador.ts` through `enCadena` and `publicar`.

## Attribution in the UI

From CoinGecko's [attribution guide](https://brand.coingecko.com/resources/attribution-guide): visible, next to the data, with a link. Use one of its texts as written:

```html
Price data by <a href="https://www.coingecko.com">CoinGecko</a>
```

The other accepted texts are "Data provided by CoinGecko", "Source: CoinGecko" and "Powered by CoinGecko API". Next to on-chain data such as liquidity or holders, use "Powered by [CoinGecko API](https://www.coingecko.com/en/api)" or "On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com)". Do not suggest a partnership or endorsement.
