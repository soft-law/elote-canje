import { expect, test } from "bun:test";
import { MAQUINA } from "./maquina4.ts";
import { FERIA_MIXTA, MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50, PUNTOS_MULTI, retorno } from "./multi.ts";
import { pendientes, reservaUsdc } from "./plan.ts";
import { PRUEBA } from "./prueba.ts";

const bytes = (s: string) => new TextEncoder().encode(s).length;
const USDC = 1_000_000n;

test("six value levels at 0.7x, 1x, 1.3x, 2x, 2.5x and 3x the ticket; odds 40 / 36 / 20 / 2.5 / 1 / 0.5 %", () => {
  for (const m of [MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50]) {
    expect(m.premios.map((p) => (p.valor * 10n) / m.precioUsdc)).toEqual([7n, 10n, 13n, 20n, 25n, 30n]);
    expect(m.premios.map((p) => p.piezas)).toEqual([80, 72, 40, 5, 2, 1]);
    expect(m.premios.every((p) => !p.vale)).toBe(true); // every tier is a value voucher (Physical)
    expect(pendientes(m)).toEqual([]);
    for (const p of m.premios) expect(bytes(p.nombre)).toBeLessThanOrEqual(32);
    expect(m.coleccion).not.toMatch(/\d|Galeón|máquina/i); // no machine numbers for players
  }
  expect(MULTI.premios.map((p) => p.valor)).toEqual([10_500_000n, 15n * USDC, 19_500_000n, 30n * USDC, 37_500_000n, 45n * USDC]);
});

test("expected return per 15 USDC ticket: face 0.99x, 0.9405x sold at 95%, 0.9603x exchanged at 97%", () => {
  const r = retorno(MULTI);
  expect(r.valorEsperado).toBe(14_850_000n);
  expect(r.vendiendo).toBe(14_107_500n);
  expect(r.cambiando).toBe(14_404_500n);
  expect(r.margenVendiendo).toBe(892_500n); // 5.95% of the ticket
  expect(r.margenCambiando).toBe(595_500n); // 3.97%
});

test("the approved rates for this desk only: sell 95%, exchange 97%, 30 days; machine #4 keeps 85 / 88", () => {
  expect(MULTI.terminos).toEqual({ venderBps: 9_500, cambiarBps: 9_700, windowSecs: 30 * 86_400 });
  expect(MAQUINA.terminos).toEqual({ venderBps: 8_500, cambiarBps: 8_800, windowSecs: 30 * 86_400 });
});

test("its own test USDC (the reserve must be minted before the faucet takes the mint); exchange tokens shared with machine #4", () => {
  const usdc = (m: typeof MAQUINA) => m.fichas.find((f) => !f.precio)!.semilla;
  expect(new Set([MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50, MAQUINA, PRUEBA].map(usdc)).size).toBe(6);
  expect(MULTI.fichas.filter((f) => f.precio)).toEqual(MAQUINA.fichas.filter((f) => f.precio));
  expect(new Set([MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50, MAQUINA, PRUEBA].map((m) => m.id)).size).toBe(6);
});

test("the reserve: 95% of every voucher, 2,000 pulls", () => {
  expect(MULTI.premios.reduce((s, p) => s + p.piezas, 0) * MULTI.multiplicarPiezas).toBe(2_000);
  expect(reservaUsdc(MULTI)).toBe(28_215_000_000n); // 2000 x 14.85 x 95%
  expect(MULTI.usdcLibre).toBe(3_000n * USDC); // backs the points budget
});

test("points at a third of the spread at most: 166 bps sold (spread 500), 100 exchanged (spread 300); a pull is the ticket", () => {
  const { config, usdcPorPunto } = PUNTOS_MULTI(MULTI);
  expect(config.venderBps * 3).toBeLessThanOrEqual(10_000 - MULTI.terminos.venderBps);
  expect(config.cambiarBps * 3).toBeLessThanOrEqual(10_000 - MULTI.terminos.cambiarBps);
  expect([config.venderBps, config.cambiarBps]).toEqual([166, 100]);
  for (const m of [MULTI, MULTI_5, MULTI_50]) expect(BigInt(PUNTOS_MULTI(m).config.puntosPorTiro) * usdcPorPunto).toBe(m.precioUsdc);
});

import { puntosDe } from "../../client/src/index.ts";
test("which vouchers earn no points (acreditar refuses 0): only an exchanged x0.7 on the 5 USDC machine", () => {
  const ceros: string[] = [];
  for (const [nombre, m] of [["multi", MULTI], ["multi-5", MULTI_5], ["multi-50", MULTI_50]] as const) {
    const { config, usdcPorPunto } = PUNTOS_MULTI(m);
    for (const p of m.premios) {
      if (puntosDe(p.valor, m.terminos.venderBps, config.venderBps, usdcPorPunto) === 0n) ceros.push(`${nombre} ${p.nombre} vender`);
      if (puntosDe(p.valor, m.terminos.cambiarBps, config.cambiarBps, usdcPorPunto) === 0n) ceros.push(`${nombre} ${p.nombre} cambiar`);
    }
  }
  // The web must not add `acreditar` to that swap's transaction: it would revert the whole exchange.
  expect(ceros).toEqual(["multi-5 Vale ×0.7 cambiar"]);
});

import { FERIA_15, FERIA_5, FERIA_50, hermanas } from "./multi.ts";
test("the fair's three multipliers share one test USDC, with their own ids and the first three's numbers", () => {
  const usdc = (m: typeof MAQUINA) => m.fichas.find((f) => !f.precio)!.semilla;
  expect(new Set([FERIA_5, FERIA_15, FERIA_50].map(usdc)).size).toBe(1);
  expect([MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50, MAQUINA, PRUEBA].map(usdc)).not.toContain(usdc(FERIA_5));
  expect(new Set([FERIA_5, FERIA_15, FERIA_50, MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50, MAQUINA, PRUEBA].map((m) => m.id)).size).toBe(9);
  for (const [f, m] of [[FERIA_5, MULTI_5], [FERIA_15, MULTI], [FERIA_50, MULTI_50]] as const) {
    expect({ ...f, id: 0, fichas: f.fichas.slice(1) }).toEqual({ ...m, id: 0, fichas: m.fichas.slice(1) });
    expect(PUNTOS_MULTI(f)).toEqual(PUNTOS_MULTI(m));
    expect(pendientes(f)).toEqual([]);
  }
  expect(hermanas(FERIA_15).map((m) => m.id)).toEqual([8, 10]);
  expect(hermanas(MULTI)).toEqual([]);
});

test("the fair's mixed machine: machine #4's prizes and rates on the fair's test USDC, a tenth of the pieces", () => {
  const usdc = (m: typeof MAQUINA) => m.fichas.find((f) => !f.precio)!.semilla;
  expect(usdc(FERIA_MIXTA)).toBe(usdc(FERIA_5));
  expect(FERIA_MIXTA.fichas.filter((f) => f.precio)).toEqual(MAQUINA.fichas.filter((f) => f.precio));
  expect(FERIA_MIXTA.premios).toEqual(MAQUINA.premios);
  expect(FERIA_MIXTA.terminos).toEqual(MAQUINA.terminos);
  expect(new Set([MAQUINA, PRUEBA, MULTI, MULTI_PRUEBA, MULTI_5, MULTI_50, FERIA_5, FERIA_15, FERIA_50, FERIA_MIXTA].map((m) => m.id)).size).toBe(10);
  expect(reservaUsdc(FERIA_MIXTA)).toBe(5_950n * USDC); // deposited from the authority's balance: the faucet holds the mint
  expect(FERIA_MIXTA.coleccion).not.toMatch(/\d|Galeón|máquina/i);
  expect(pendientes(FERIA_MIXTA)).toEqual([]);
});
