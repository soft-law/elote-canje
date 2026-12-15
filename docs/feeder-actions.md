# The price feeder on GitHub Actions

[`.github/workflows/feeder.yml`](../.github/workflows/feeder.yml) runs the feeder once every 20 minutes:

```sh
bun scripts/precios/alimentador.ts --once --despliegues=devnet,devnet-prueba,devnet-multi,devnet-multi-5,devnet-multi-50,devnet-feria-5,devnet-feria-15,devnet-feria-50,devnet-feria-mixta
```

One CoinGecko call per run serves all five desks. Each desk gets its 18 posts in one transaction. A run takes under a minute.

The schedule does nothing until you switch it on (step 3). Manual runs always work.


## 1. Secrets

| Secret | Required | What it is | Read by the script as |
|---|---|---|---|
| `COINGECKO_API_KEY` | no, but recommended | The CoinGecko key. A key alone means the pro (Analyst) plan. Without it the feeder runs keyless and posts liquidity as 0 | `COINGECKO_API_KEY` |
| `FEEDER_KEYPAIR` | yes | The JSON content of the desks' feeder keypair (a Solana CLI file, an array of 64 numbers). Its address is the `feeder` in every `despliegues/*.json` | written to a temp file, passed as `ALIMENTADOR_KEYPAIR` |
| `RPC_URL` | no | A devnet RPC URL. Empty: `https://api.devnet.solana.com`. The script refuses any network but devnet | `SOLANA_RPC_URL` |

The hackathon's Analyst key is free until 31 December 2026. After that it stops working and every run fails on the CoinGecko read (exit 4). Before then, replace it with another key, or delete the secret: the feeder then runs keyless (`api.coingecko.com`, no liquidity data, which the desks do not require).

Optional repository variable: `COINGECKO_PLAN` = `demo` if the key is a Demo key. Leave it unset for the Analyst key.

Set them from a terminal with [gh](https://cli.github.com). Each command reads the value from the keychain, a file or a hidden prompt. Nothing is echoed or saved in the shell history.

```sh
# The CoinGecko key, from the macOS keychain
security find-generic-password -a elote -s coingecko-api-key -w | gh secret set COINGECKO_API_KEY -R soft-law/elote-canje

# The feeder's keypair, from its file (set FEEDER_KEYPAIR_FILE to its path first)
gh secret set FEEDER_KEYPAIR -R soft-law/elote-canje < "$FEEDER_KEYPAIR_FILE"

# Optional: a private devnet RPC. gh asks for the value without showing it
gh secret set RPC_URL -R soft-law/elote-canje
```

Check that the file is the feeder before you upload it. This prints only the public address:

```sh
solana-keygen pubkey "$FEEDER_KEYPAIR_FILE"   # must print the "feeder" of despliegues/devnet.json
```

At run time the workflow writes the keypair to `$RUNNER_TEMP/feeder.json` with mode 600, and deletes it in a final step that always runs. GitHub masks secret values in the log. The job has read-only access to the repository.

## 2. Run it once by hand

```sh
gh workflow run feeder.yml -R soft-law/elote-canje -f dry_run=true    # simulates every post, sends nothing
gh run watch -R soft-law/elote-canje                                  # follow it; the log lists each post
gh workflow run feeder.yml -R soft-law/elote-canje                    # a real run
```

Or in the browser: Actions, "Price feeder", "Run workflow".

The log shows one block per desk. Each block lists the posts as `post BONK: price … observed 20s ago`, then the batch's Explorer link.

## 3. Switch the schedule on

Stop the feeder that runs on a computer first (see "Two feeders" below). Then:

```sh
gh variable set FEEDER_ENABLED -R soft-law/elote-canje --body true
```

GitHub runs scheduled workflows only from the default branch. In public repositories it disables them after 60 days without commits.

## 4. Switch it off

```sh
gh variable set FEEDER_ENABLED -R soft-law/elote-canje --body false   # scheduled runs are skipped; manual runs still work
gh workflow disable feeder.yml -R soft-law/elote-canje                # or switch the whole workflow off
```

To remove the key from GitHub: `gh secret delete FEEDER_KEYPAIR -R soft-law/elote-canje`. If the key may have leaked, follow "If the feeder key leaks" in the [README](../README.md#prices).

## Exit codes

| Code | Meaning | The job |
|---|---|---|
| 0 | all posted, or CoinGecko had no newer price | passes |
| 1 | some refused or limited, the rest posted | passes with a warning |
| 2 | all refused | fails |
| 3 | configuration (missing secret, wrong feeder) | fails |
| 4 | reading CoinGecko or the chain failed | fails |
| 5 | publishing failed | fails |

## Is every 20 minutes enough?

Yes, with room to spare.

- The program refuses `cambiar` when a price is more than 3,600 s old (`max_age_secs`, the same on all five desks; `--estado` prints it). It counts the age from CoinGecko's `last_updated_at`, not from the post (`programs/elote_canje/src/instructions/prices.rs`).
- On 11 Dec a run posted prices that CoinGecko had observed 12 to 53 s earlier.
- GitHub can start a scheduled run late. Assume up to 15 minutes. If one run is on time and the next is 15 minutes late, they are 35 minutes apart. The oldest price is then about 36 minutes old, 24 minutes inside the limit.
- **One missed run.** GitHub sometimes drops a scheduled run. Then the gap is 40 minutes, or 55 if the next run is also 15 minutes late. The oldest price is then at most about 56 minutes old. That is still inside the limit, but only just.
- **Two missed runs in a row.** The prices expire. `cambiar` then refuses with `StalePrice` for those assets. `cobrar` and `vender` do not use a price, so they keep working. The next run that succeeds posts fresh prices and `cambiar` works again. Nobody has to step in. After an hour without posts the program's band widens by itself (README, "Prices"), so a market move during the gap does not block the next post.
- **Each run starts the next.** The schedule alone left this repository hours without a run (14 Dec 2026: one scheduled run in a day), so the last step waits 18 minutes and dispatches the workflow again; the schedule only restarts the chain if a run dies. The wait is billed: in a private repository this is about 1,440 Actions minutes a day instead of about 72. Set `FEEDER_ENABLED` to `false` to stop the chain.
- `--once` does not shorten the wait when a price is about to expire. Only the loop mode does that (`proximaEspera`). The cron interval is the whole safety margin.
- If CoinGecko has no newer observation for an asset, the run leaves it unchanged. Its on-chain age keeps growing. No cron schedule can fix that.

## Two feeders

The feeder can also run as a long process on a computer (`--intervalo=1200`). Both use the same key and the same desks. Running both at once is safe: the program takes only newer observations. But they race. A batch that loses the race is refused and sent again one post at a time. A run can then end with code 1, or 5 if every post lost. Stop the local process before you switch the schedule on.
