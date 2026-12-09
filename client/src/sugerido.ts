/**
 * The asset the web suggests for a value voucher, derived from the pull's own verifiable randomness, so anyone can
 * recompute it. The player may choose another. Same construction as the gacha's draw:
 * u64 LE of sha256(randomness ‖ tag ‖ index), with its own tag (the gacha uses "pick" and "reroll").
 *
 * The candidates are the desk's registered exchange assets with a fresh price AT THAT MOMENT, so the suggestion also
 * depends on chain state when it is computed (a price that expires changes the list). Ordered by the mainnet mint
 * each one mirrors, so the order does not depend on which test mints a desk uses.
 */
import { getAddressEncoder, type Address } from "@solana/kit";

export const TAG_SUGERIDO = "elote-sugerido";

/** Offsets of the gacha's `Pull` account (200 bytes), pinned against a real fulfilled pull in the tests. */
const PULL = { status: 80, snapshot: 81, randomness: 139, count: 171, tiers: 173 } as const;

export type TiroAleatorio = { status: number; snapshot: number[]; randomness: Uint8Array; tiers: number[] };
export function leerTiroAleatorio(d: Uint8Array): TiroAleatorio {
  if (d.length !== 200) throw new Error("not a pull of the gacha");
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const count = d[PULL.count]!;
  return {
    status: d[PULL.status]!,
    snapshot: Array.from({ length: 6 }, (_, i) => v.getUint32(PULL.snapshot + 4 * i, true)),
    randomness: d.slice(PULL.randomness, PULL.randomness + 32),
    tiers: [...d.slice(PULL.tiers, PULL.tiers + count)],
  };
}

/** u64 LE of sha256(randomness ‖ tag ‖ index): the gacha's `indexed_roll`. */
export async function tiradaIndexada(randomness: Uint8Array, tag: string, index: number): Promise<bigint> {
  if (randomness.length !== 32) throw new Error("randomness must be 32 bytes");
  if (!Number.isInteger(index) || index < 0 || index > 4) throw new Error("index of a pack: 0 to 4");
  const t = new TextEncoder().encode(tag);
  const datos = new Uint8Array(32 + t.length + 1);
  datos.set(randomness, 0);
  datos.set(t, 32);
  datos[32 + t.length] = index;
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", datos));
  return new DataView(h.buffer).getBigUint64(0, true);
}

type Candidato = { mint: Address; mirrors: Address; price: { price: bigint; observedAt: bigint }; limits: { maxAgeSecs: number; active: boolean } };

const bytes = (a: Address) => getAddressEncoder().encode(a);
function porMirrors(a: Candidato, b: Candidato): number {
  const x = bytes(a.mirrors), y = bytes(b.mirrors);
  for (let i = 0; i < 32; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** The desk's exchange assets `cambiar` accepts now: a posted price no older than its limit; never USDC. */
export function candidatosFrescos<T extends Candidato>(activos: T[], o: { now: bigint; usdcMint: Address }): T[] {
  return activos
    .filter((a) => a.mint !== o.usdcMint && a.limits.active && a.price.price > 0n && o.now - a.price.observedAt <= BigInt(a.limits.maxAgeSecs))
    .sort(porMirrors);
}

/** Uniform over the candidates (in mirrors order), from the pull's randomness and the voucher's index in its pack. Null if none. */
export async function activoSugerido<T extends Candidato>(randomness: Uint8Array, index: number, candidatos: T[]): Promise<T | null> {
  const r = await tiradaIndexada(randomness, TAG_SUGERIDO, index);
  if (!candidatos.length) return null;
  const orden = [...candidatos].sort(porMirrors);
  return orden[Number(r % BigInt(orden.length))]!;
}
