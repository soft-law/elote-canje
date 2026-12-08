import { expect, test } from "bun:test";
import { cantidadPorValor, cotizarCambio, multiplicadorVigente, primaBps } from "./cotizar.ts";
import { leerPrecio } from "./precio.ts";

const USD = 1_000_000n;

test("voucher amount, rounded down", () => {
  // 5 / 0.00000193 = 2,590,673.575129533... BONK (5 decimals)
  expect(cantidadPorValor(5n * USD, leerPrecio("1.93e-06"), 5).crudo).toBe(259067357512n);
  // 8 / 0.123007 = 65.036949441901680... WIF (6 decimals)
  expect(cantidadPorValor(8n * USD, leerPrecio("0.123007"), 6).crudo).toBe(65036949n);
  expect(cantidadPorValor(10n * USD, { mantisa: 1n, exponente: 1 }, 0).crudo).toBe(1n);
});

test("exchange quote divides once", () => {
  // 75 x 88% = 66; 66 / 134.14 = 0.492023259281... (8 decimals)
  expect(cotizarCambio(75n * USD, 8_800n, leerPrecio("134.14"), 8).crudo).toBe(49202325n);
  // flooring 3 micro-USD x 50% to 1 before dividing would give 10, not 15
  expect(cotizarCambio(3n, 5_000n, { mantisa: 1n, exponente: 0 }, 7).crudo).toBe(15n);
});

test("scaled mint: raw shrinks by the multiplier, displayed does not", () => {
  // NFLXx after its 10:1 split
  const q = cantidadPorValor(5887n * USD, leerPrecio("58.87"), 8, leerPrecio("10"));
  expect(q).toEqual({ crudo: 1_000_000_000n, mostrado: 10_000_000_000n });
});

test("picks the multiplier in force", () => {
  const m = { multiplier: "1", newMultiplier: "10", newMultiplierEffectiveTimestamp: 100 };
  expect(multiplicadorVigente(m, 99)).toEqual({ mantisa: 1n, exponente: 0 });
  expect(multiplicadorVigente(m, 100)).toEqual({ mantisa: 1n, exponente: 1 });
});

test("refuses bad input", () => {
  expect(() => cantidadPorValor(USD, leerPrecio("0"), 6)).toThrow();
  expect(() => cantidadPorValor(-1n, leerPrecio("1"), 6)).toThrow();
  expect(() => cotizarCambio(USD, 10_001n, leerPrecio("1"), 6)).toThrow();
  expect(() => cantidadPorValor(USD, leerPrecio("1"), 6, leerPrecio("0"))).toThrow();
});

test("premium and discount in bps", () => {
  expect(primaBps(leerPrecio("101"), leerPrecio("100"))).toBe(100n);
  expect(primaBps(leerPrecio("99.5"), leerPrecio("100"))).toBe(-50n);
});

test("same results as the program's tokens_out (inputs from programs/elote_canje/src/price.rs)", () => {
  const q = (v: bigint, bps: bigint, price: bigint, expo: number, dec: number) => cotizarCambio(v, bps, { mantisa: price, exponente: expo }, dec).crudo;
  expect(q(25_000_000n, 8_800n, 1_900_000n, -12, 5)).toBe(1_157_894_736_842n);
  expect(q(25_000_000n, 8_800n, 1_900_123_456n, -15, 5)).toBe(1_157_819_505_386n);
  expect(q(75_000_000n, 8_800n, 412_370_000_000_000n, -12, 8)).toBe(16_005_044n);
  expect(q(1n, 1n, 1n, 0, 0)).toBe(0n);
  expect(q(3_000_000n, 10_000n, 2n, 0, 0)).toBe(1n);
});
