/**
 * Quotes. Pure functions, bigint only, one final division, always rounded down.
 *
 * RAW vs DISPLAYED on scaled Token-2022 mints (all xStocks)
 *   raw       = integer in the token account; what a transfer instruction moves.
 *   displayed = raw x multiplier; what wallets show. One displayed unit tracks one share.
 *
 * CoinGecko's price refers to the DISPLAYED unit. Measured on mainnet, 2026-12-08 ~07:43 UTC:
 *   NFLXx  multiplier in force 10 (10:1 split). Raydium pool 7RQXW5KE...S151bL: 588.35 USDC per 10^8 raw.
 *          CoinGecko 58.87, perpetual index of NFLX 59.0. 588.35 / 10 = 58.83.
 *   SPYx   multiplier in force 1.007474. Raydium pool 6truu3rZ...vnDDE, sqrt_price read from the account:
 *          729.20 USDC per 10^8 raw. CoinGecko 723.50. 729.20 / 1.007474 = 723.79.
 * So raw = usd x 10^decimals / (price x multiplier).
 *
 * Use the multiplier of the mint that is actually paid out. A plain devnet test mint has none (1),
 * whatever the mainnet mint it imitates says today.
 */
import { aExponente, diez, leerPrecio, type Precio } from "./precio.ts";

export type Cantidad = { crudo: bigint; mostrado: bigint };
export const UNO: Precio = { mantisa: 1n, exponente: 0 };
const BPS = 10_000n;

/** Token amount for a value in micro-USD (6 decimals, like USDC). */
export function cantidadPorValor(usdMicros: bigint, precio: Precio, decimales: number, multiplicador: Precio = UNO): Cantidad {
  return cotizarCambio(usdMicros, BPS, precio, decimales, multiplicador);
}

/**
 * Exchange: value x bps / price. To match the program's `tokens_out` to the unit, pass the posted price
 * ({ mantisa: price, exponente: expo }) and no multiplier: the posted price already includes it.
 */
export function cotizarCambio(usdMicros: bigint, bps: bigint, precio: Precio, decimales: number, multiplicador: Precio = UNO): Cantidad {
  if (usdMicros < 0n) throw new RangeError("negative value");
  if (bps < 0n || bps > BPS) throw new RangeError("bps out of 0..10000");
  if (precio.mantisa <= 0n || multiplicador.mantisa <= 0n) throw new RangeError("price and multiplier must be positive");
  if (!Number.isInteger(decimales) || decimales < 0 || decimales > 18) throw new RangeError("bad decimals");
  const e = precio.exponente + multiplicador.exponente;
  const arriba = usdMicros * bps * diez(decimales) * diez(Math.max(0, -e));
  const abajo = 1_000_000n * BPS * precio.mantisa * multiplicador.mantisa * diez(Math.max(0, e));
  const crudo = arriba / abajo;
  return { crudo, mostrado: aExponente({ mantisa: crudo * multiplicador.mantisa, exponente: multiplicador.exponente }, 0, "abajo").mantisa };
}

export type EstadoEscala = { multiplier: string; newMultiplier: string; newMultiplierEffectiveTimestamp: number };

/** The mint stores two multipliers; the new one counts from its effective timestamp on. */
export function multiplicadorVigente(e: EstadoEscala, ahora: number): Precio {
  return leerPrecio(ahora >= e.newMultiplierEffectiveTimestamp ? e.newMultiplier : e.multiplier);
}

/** Premium (+) or discount (-) of a token price against a reference, in bps, truncated toward zero. */
export function primaBps(precio: Precio, referencia: Precio): bigint {
  if (referencia.mantisa <= 0n) throw new RangeError("reference must be positive");
  const e = Math.min(precio.exponente, referencia.exponente);
  const r = aExponente(referencia, e, "abajo").mantisa;
  return ((aExponente(precio, e, "abajo").mantisa - r) * BPS) / r;
}
