# Submission texts

For the Superteam × CoinGecko "Long Tail" form, Consumer Apps track. Closes 15 Dec 2026, 23:59 UTC.

Claims marked **[NOT ON THE WEB YET]** work on devnet and from the terminal (`scripts/jugar.ts`), but the live site (www.elote.baby, checked 11 Dec) does not show them yet. Drop or reword each one if that part is not live when the video is recorded or the form is sent.

**15 Dec:** the app now opens on a 3D fair; `/app/gacha` plays the mixed machine on the shared test USDC, and the multiplier tables of 5, 15 and 50 are stands, so the multiplier claims are on the web. The submission is the Solana programs; the only app link is https://www.elote.baby. No spin had been signed from the web after the 14 and 15 Dec upgrades when this was written: try one before recording.

What the live site shows on 11 Dec (checked signed out; the signed-in screens are read from the web's code on main): the main machine (15 test USDC a spin, six prizes), the value of each token voucher and the average return with "Price data by CoinGecko", the faucet, the 3D spin stage after a spin, points, and exchange into six tokens (BONK, WIF, NVIDIA, Tesla, the S&P 500 and gold; the web's token list on main has exactly these six for the main machine).

## Project name and one line

**Elote.** A Mexican gacha on Solana: spin a pirinola, win a bottle or a token, and exchange it at CoinGecko's price.

## Pitch (one paragraph)

Elote is a Mexican gacha. You spin a pirinola and win a bottle of tequila or mezcal, or a voucher for a memecoin or a tokenized stock. A bottle can be sold back for USDC, or exchanged at the desk for a token at CoinGecko's live price, posted on Solana. Every prize shows what it is worth now, and the page says how much of each spin comes back on average. The desk pays only in tokens that pass a CoinGecko screen of liquidity, volume, age and holder concentration: 18 chosen out of 133 candidates (17 passed, plus NVIDIA, already live and kept under review) **[NOT ON THE WEB YET: the web offers 6 of the 18]**. Points from each sale or exchange pay for more spins. It runs on devnet with test tokens.

## What role does CoinGecko API play in your project? (about 150 words)

CoinGecko decides what the desk may pay with, what each prize is worth and what an exchange pays. First, a screen reads CoinGecko's own lists: the Solana memecoin category and the largest tokenized stocks, ETFs and commodities, with their Solana mints. For each one it checks 24h volume and age (`/coins/markets`), liquidity (`/onchain/…/tokens/multi`) and the top 10 holders' share (`/onchain/…/tokens/{mint}/info`). 17 of 133 candidates passed; the desk pays in those 17 and NVIDIA **[NOT ON THE WEB YET: the web offers 6]**. Second, `/simple/price` sets how many tokens each token voucher pays. Third, a feeder posts `/simple/price` to the desk program every 20 minutes, with CoinGecko's `last_updated_at`. Stock tokens also get a reference price from perpetual markets (`/derivatives`). The program refuses a price more than an hour old, so an exchange always uses a recent CoinGecko price. The key never reaches the browser. The web reads prices from the chain and shows "Price data by CoinGecko".

## How does your project use Solana? (about 150 words)

Two Anchor programs on devnet. The gacha sells spins in USDC or SOL and draws prizes with MagicBlock's verifiable randomness. A pull can run in a MagicBlock ephemeral rollup and come back to the base layer. Each prize is a Metaplex Core asset that the player owns and can transfer. The exchange desk, `elote_canje`, holds every prize in program-owned vaults. Opening a machine reserves all of them in one transaction. The desk burns a voucher and pays in the same transaction: its tokens, USDC, or another token at the price the feeder posted. The program checks that price's age and an hourly band. Stock tokens are Token-2022 mints with the same issuer powers as real xStocks. Points live on chain, are backed by USDC in the vault, and pay for a spin by calling the gacha's own instruction. The feeder posts 18 prices in one v1 transaction.

## Demo video script (3 minutes)

Record on www.elote.baby in English, signed in, with devnet SOL and test USDC ready. Times are targets.

| Time | Screen | Voice |
|---|---|---|
| 0:00 to 0:12 | The gacha page, top | "Most people never touch tokenized stocks or memecoins. Elote hides them inside a game they already know: a Mexican gacha." |
| 0:12 to 0:30 | Scroll to "What each face holds" | "Six faces: bottles of tequila and mezcal, and vouchers for BONK, WIF and NVIDIA. Each token voucher shows its value now. The page also says how much of a 15 USDC spin comes back on average. Price data by CoinGecko." |
| 0:30 to 0:55 | Press Spin once; the 3D stage opens; the pirinola lands | "A spin costs 15 test USDC. MagicBlock's verifiable randomness picks the face, on Solana. The stage shows what landed." |
| 0:55 to 1:15 | The prize card: the bottle and its value; claim it | "Say what landed, for example: I won an espadín mezcal, worth 25 USDC. It is now a Metaplex Core asset in my wallet." |
| 1:15 to 1:50 | Exchange: choose Tesla, show the amount and "Price data by CoinGecko" with its time; sign | "I can sell it for USDC, or exchange it. I pick Tesla. The desk pays at CoinGecko's price, posted on chain a few minutes ago. If that price were more than an hour old, the program would refuse. One transaction: the voucher is burned and the Tesla test token arrives." **[CHECK: the web's exchange screen shows "Price data by CoinGecko" with the price's time (in its code on main); a separate price card was not seen on the live site, which was checked signed out only]** |
| 1:50 to 2:15 | Terminal or the screening file `scripts/precios/seleccion/2026-12-09-pro.md` | "Which tokens can the desk pay in? A screen reads CoinGecko's memecoin and tokenized-asset lists, 133 candidates. It checks liquidity, volume, age and holder concentration. 17 passed. The desk pays in those, plus NVIDIA, which we keep under review." **[NOT ON THE WEB YET: on the web, 6 of the 18]** |
| 2:15 to 2:35 | Points in the spin bar; pay a spin with points | "Every sale or exchange earns points, recorded on chain. 300 points pay for a spin." |
| 2:35 to 2:50 | Explorer: the price post transaction, or "How the draw is checked" | "Fairness: the draw is verifiable, every prize is reserved before the machine opens, and a price can't be older than an hour." |
| 2:50 to 3:00 | Back to the gacha page | "Elote. Mexican products, Mexican markets, into the world. Devnet today, test tokens only." |

Optional cut: replace 2:15 to 2:35 with one spin at the fair's 5 USDC table (`/app?stand=table-5`); the multiplier tables are on the web since 15 Dec. The app now opens on the 3D fair: start the video there and walk to the gacha stand, or open `/app/gacha` directly.

## Other form fields

- Live app: https://www.elote.baby/app/gacha
- Public GitHub repository: TODO (owner)
- Demo video link: TODO (owner)
- Team members' X handles: TODO (owner)
- Optional feedback on CoinGecko API: TODO (owner). A possible note: `/rwas/*` has no field for the official share price, so the reference uses the median index of perpetual markets as a proxy.
