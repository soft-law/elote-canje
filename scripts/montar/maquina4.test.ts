import { expect, test } from "bun:test";
import activos from "../precios/activos.json";
import { SALTO_MAX_BPS } from "../precios/alimentador.ts";
import { MAQUINA, URI_PENDIENTE } from "./maquina4.ts";
import { cantidadDelVale, faltante, pendientes, reservaUsdc } from "./plan.ts";

const bytes = (s: string) => new TextEncoder().encode(s).length;

test("the gacha's limits: 6 tiers, names of 32 bytes, URIs of 128", () => {
  expect(MAQUINA.premios.length).toBeLessThanOrEqual(6);
  for (const p of MAQUINA.premios) {
    expect(bytes(p.nombre)).toBeLessThanOrEqual(32);
    expect(bytes(p.uri)).toBeLessThanOrEqual(128);
  }
});

test("the odds and the expected value of a 15 USDC ticket", () => {
  const piezas = MAQUINA.premios.map((p) => p.piezas);
  expect(piezas).toEqual([40, 25, 15, 10, 6, 3]);
  const valor = MAQUINA.premios.reduce((s, p) => s + p.valor * BigInt(p.piezas), 0n);
  expect(Number(valor / 99n) / 1e6).toBeCloseTo(13.535, 3);
  expect(valor / 99n).toBeLessThan(MAQUINA.precioUsdc);
});

test("every token says it is a test, and matches activos.json", () => {
  for (const f of MAQUINA.fichas) {
    expect(f.nombre).toContain("Test");
    expect(f.simbolo[0]).toBe("t");
    if (!f.precio) continue;
    const a = activos.find((x) => x.simbolo === f.precio!.activo)!;
    expect({ mint: a.mint, decimales: a.decimales }).toEqual({ mint: f.imita, decimales: f.decimales });
    expect(BigInt(f.precio.maxJumpBps)).toBe(SALTO_MAX_BPS[a.tipo as keyof typeof SALTO_MAX_BPS]);
  }
  for (const p of MAQUINA.premios) if (p.vale) expect(MAQUINA.fichas.some((f) => f.semilla.endsWith(`-${p.vale}`))).toBe(true);
});

test("a voucher's amount is value / price, rounded down", () => {
  const bonk = { mantisa: 193431468087092n, exponente: -20 };
  expect(cantidadDelVale(5_000_000n, bonk, 5)).toBe(258_489_482_060n); // 2,584,894.82060 BONK
  expect(cantidadDelVale(40_000_000n, { mantisa: 1336n, exponente: -1 }, 8)).toBe(29_940_119n); // 0.29940119...
});

test("the USDC reserved is what selling every product would pay", () => {
  expect(reservaUsdc(MAQUINA)).toBe(59_500_000_000n); // 100 x (15x15 + 10x25 + 3x75) x 85%
});

test("a top-up fills the reserve exactly and ignores a small dip of the free inventory", () => {
  expect(faltante({ reserva: 1_000n, libre: 100n, boveda: 0n })).toBe(1_100n);
  expect(faltante({ reserva: 1_000n, libre: 100n, boveda: 1_090n })).toBe(0n);
  expect(faltante({ reserva: 1_000n, libre: 100n, boveda: 1_089n })).toBe(11n);
  expect(faltante({ reserva: 1_000n, libre: 0n, boveda: 999n })).toBe(1n);
  expect(faltante({ reserva: 1_000n, libre: 100n, boveda: 5_000n })).toBe(0n);
});

test("placeholder art is found anywhere", () => {
  const listo = { ...MAQUINA, coleccionUri: "https://x/c.json", premios: MAQUINA.premios.map((p) => ({ ...p, uri: "https://x/1.json" })) };
  expect(pendientes(listo)).toEqual([]);
  expect(pendientes({ ...listo, coleccionUri: URI_PENDIENTE })).toEqual(["collection"]);
  expect(pendientes({ ...listo, premios: [{ ...listo.premios[0]!, uri: URI_PENDIENTE }] })).toEqual([listo.premios[0]!.nombre]);
});

test("gold, the S&P 500 and Tesla are for exchange only: mirrored like the real tokens, never a prize", () => {
  const solo = MAQUINA.fichas.filter((f) => ["XAUt0", "SPYx", "TSLAx"].includes(f.precio?.activo ?? ""));
  expect(solo.map((f) => [f.simbolo, f.imita, f.decimales, !!f.token2022])).toEqual([
    ["tXAUT", "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P", 6, false], // Tether Gold on Solana: classic SPL Token
    ["tSPY", "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", 8, true], // xStocks: Token-2022
    ["tTSLA", "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", 8, true],
  ]);
  for (const f of solo) {
    expect(MAQUINA.premios.some((p) => p.vale && f.semilla.endsWith(`-${p.vale}`))).toBe(false);
    expect(f.precio!.libreUsd).toBe(100_000n * 1_000_000n);
    expect(new TextEncoder().encode(f.semilla).length).toBeLessThanOrEqual(32);
    expect(activos.find((a) => a.simbolo === f.precio!.activo)!.alimentar).toBe(true);
  }
});
