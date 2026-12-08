/** The numbers of the setup. Pure functions. */
import { cantidadPorValor } from "../precios/cotizar.ts";
import type { Precio } from "../precios/precio.ts";
import type { MAQUINA } from "./maquina4.ts";

type Maquina = typeof MAQUINA;

/** Names of what still has placeholder art. */
export const pendientes = (m: Maquina): string[] =>
  [{ nombre: "collection", uri: m.coleccionUri }, ...m.premios].filter((x) => x.uri.includes("PENDIENTE")).map((x) => x.nombre);

/** Raw units of a voucher worth `valor` (USDC base units). `multiplicador`: of the mint that pays. */
export const cantidadDelVale = (valor: bigint, precio: Precio, decimales: number, multiplicador?: Precio): bigint =>
  cantidadPorValor(valor, precio, decimales, multiplicador).crudo;

/** What `armar` will reserve in USDC: each product's sale price, for every piece. */
export const reservaUsdc = (m: Maquina): bigint =>
  m.premios.reduce((s, p) => (p.vale ? s : s + ((p.valor * BigInt(m.terminos.venderBps)) / 10_000n) * BigInt(p.piezas * m.multiplicarPiezas)), 0n);

/** Tokens to add to a vault. The free part is refilled only below 90%, so a price wobble does not mint dust. */
export function faltante({ reserva, libre, boveda }: { reserva: bigint; libre: bigint; boveda: bigint }): bigint {
  return boveda >= reserva + (libre * 9n) / 10n ? 0n : reserva + libre - boveda;
}
