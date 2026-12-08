import { expect, test } from "bun:test";
import { evaluar, type Datos } from "./seleccionar.ts";

const AHORA = Date.parse("2026-12-08T00:00:00Z");
const base: Datos = {
  idCoincide: true, decimalesCoinciden: true, volumen24h: 20e6, capitalizacion: 170e6, vistoDesde: "2022-12-29T00:00:00Z",
  liquidez: 10e6, top10: 35, emision: false, congelar: false,
};

test("full data passes; missing data is provisional, never a pass", () => {
  expect(evaluar("memecoin", base, AHORA).veredicto).toBe("PASS");
  const r = evaluar("memecoin", { ...base, liquidez: null, top10: null }, AHORA);
  expect(r.veredicto).toBe("PROVISIONAL");
  expect(r.cobertura).toBe(50);
  expect(r.razones.join()).toContain("not available");
});

test("each threshold fails on its own", () => {
  for (const malo of [{ liquidez: 1 }, { volumen24h: 1 }, { top10: 80 }, { emision: true }, { congelar: true }, { idCoincide: false }, { decimalesCoinciden: false }])
    expect(evaluar("memecoin", { ...base, ...malo }, AHORA).veredicto).toBe("FAIL");
});

test("age is only a lower bound, so a short one is unknown, not a failure", () => {
  expect(evaluar("memecoin", { ...base, vistoDesde: "2026-12-01T00:00:00Z" }, AHORA).veredicto).toBe("PROVISIONAL");
});

test("issuer controls on a stock token are noted, not failed", () => {
  const r = evaluar("accion", { ...base, emision: true, congelar: true, top10: 95 }, AHORA);
  expect(r.veredicto).toBe("PASS");
  expect(r.razones.join()).toContain("issuer");
});
