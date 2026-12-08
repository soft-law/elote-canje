/** A non-negative decimal kept exactly: mantisa x 10^exponente. Never a JS number. */
export type Precio = { mantisa: bigint; exponente: number };
export type Json = null | boolean | string | Json[] | { [k: string]: Json };

export const U64_MAX = (1n << 64n) - 1n;
export const diez = (n: number): bigint => 10n ** BigInt(n);

/** Parses JSON with every number left as its original text, so no digit goes through a float. */
export function leerJsonExacto(texto: string): Json {
  JSON.parse(texto); // rejects invalid JSON before rewriting it
  return JSON.parse(texto.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (t) => (t[0] === '"' ? t : `"${t}"`)));
}

export function leerPrecio(texto: string): Precio {
  const m = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,2}))?$/.exec(texto);
  if (!m) throw new Error(`not a non-negative decimal: ${JSON.stringify(texto.slice(0, 40))}`);
  let mantisa = BigInt(m[1]! + (m[2] ?? ""));
  let exponente = Number(m[3] ?? 0) - (m[2]?.length ?? 0);
  if (mantisa === 0n) return { mantisa, exponente: 0 };
  while (mantisa % 10n === 0n) {
    mantisa /= 10n;
    exponente++;
  }
  return { mantisa, exponente };
}

export function aExponente(p: Precio, exponente: number, redondeo: "arriba" | "abajo"): Precio {
  if (exponente <= p.exponente) return { mantisa: p.mantisa * diez(p.exponente - exponente), exponente };
  const d = diez(exponente - p.exponente);
  return { mantisa: (p.mantisa + (redondeo === "arriba" ? d - 1n : 0n)) / d, exponente };
}

/**
 * The u64 the program stores: p x 10^-expo, rounded UP so a quote never pays more than the exact price would.
 * BONK at expo -15 keeps 10 digits, so the rounding is under 1 part in 10^9.
 */
export function aCadena(p: Precio, expo: number): bigint {
  const { mantisa } = aExponente(p, expo, "arriba");
  if (mantisa > U64_MAX) throw new Error(`price does not fit in u64 at expo ${expo}`);
  return mantisa;
}

/** Exact product. */
export const por = (a: Precio, b: Precio): Precio => ({ mantisa: a.mantisa * b.mantisa, exponente: a.exponente + b.exponente });

export function comparar(a: Precio, b: Precio): -1 | 0 | 1 {
  const e = Math.min(a.exponente, b.exponente);
  const x = aExponente(a, e, "abajo").mantisa;
  const y = aExponente(b, e, "abajo").mantisa;
  return x < y ? -1 : x > y ? 1 : 0;
}

export function aDecimal(p: Precio): string {
  if (p.exponente >= 0) return (p.mantisa * diez(p.exponente)).toString();
  const s = p.mantisa.toString().padStart(1 - p.exponente, "0");
  return `${s.slice(0, p.exponente)}.${s.slice(p.exponente)}`;
}
