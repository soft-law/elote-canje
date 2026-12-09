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
  for (const malo of [{ rechazadas: ["transferFeeConfig"] }, { liquidez: 1 }, { volumen24h: 1 }, { top10: 80 }, { emision: true }, { congelar: true }, { idCoincide: false }, { decimalesCoinciden: false }])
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

import { elegir, extensionesRechazadas, simboloDeCoinGecko, tipoDeClase, type Fila } from "./seleccionar.ts";

test("mint extensions: the desk's allow-list (src/mint.rs)", () => {
  expect(extensionesRechazadas([])).toEqual([]);
  expect(extensionesRechazadas([{ extension: "scaledUiAmountConfig" }, { extension: "pausableConfig" }, { extension: "permanentDelegate" }, { extension: "metadataPointer" }, { extension: "tokenMetadata" }])).toEqual([]);
  expect(extensionesRechazadas([{ extension: "transferFeeConfig" }, { extension: "interestBearingConfig" }, { extension: "mintCloseAuthority" }])).toEqual(["transferFeeConfig", "interestBearingConfig", "mintCloseAuthority"]);
  expect(extensionesRechazadas([{ extension: "transferHook", state: { programId: null } }])).toEqual([]);
  expect(extensionesRechazadas([{ extension: "transferHook", state: { programId: "Hook111" } }])).toEqual(["transferHook"]);
  expect(extensionesRechazadas([{ extension: "defaultAccountState", state: { accountState: "initialized" } }])).toEqual([]);
  expect(extensionesRechazadas([{ extension: "defaultAccountState", state: { accountState: "frozen" } }])).toEqual(["defaultAccountState"]);
});

test("kinds and symbols", () => {
  expect([tipoDeClase("stock"), tipoDeClase("etf"), tipoDeClase("commodity")]).toEqual(["accion", "accion", "materia"]);
  expect(simboloDeCoinGecko("nvdax", "xstocks-ecosystem")).toBe("NVDAx");
  expect(simboloDeCoinGecko("pengu")).toBe("PENGU");
  expect(simboloDeCoinGecko("$cwif")).toBe("CWIF");
});

const fila = (id: string, tipo: Fila["tipo"], o: Partial<Fila> = {}): Fila =>
  ({ id, simbolo: id.toUpperCase(), tipo, veredicto: "PASS", capitalizacion: 100, liquidez: 1e6, ...o });

test("choice: live ones stay, one token per tokenized asset, memecoins up to 12, the rest by market cap", () => {
  const memes = Array.from({ length: 14 }, (_, i) => fila(`m${i}`, "memecoin", { capitalizacion: 1000 - i }));
  const filas = [
    ...memes, fila("trump", "memecoin", { capitalizacion: 5000 }),
    fila("nvda-x", "accion", { rwaId: "nvidia", liquidez: 4e6, capitalizacion: 500 }), fila("nvda-on", "accion", { rwaId: "nvidia", liquidez: 3e3, capitalizacion: 600 }),
    fila("gold", "materia", { rwaId: "gold", capitalizacion: 900 }), fila("aapl", "accion", { rwaId: "apple", veredicto: "FAIL", capitalizacion: 999 }),
    fila("viva", "accion", { rwaId: "spy", veredicto: "FAIL", capitalizacion: 1 }),
  ];
  const r = elegir(filas, { objetivo: 15, memecoinsMax: 12, vivos: ["viva", "m13"], politicos: ["trump"] });
  expect(r.elegidos.filter((id) => id.startsWith("m"))).toHaveLength(12);
  expect(r.elegidos).toContain("m13"); // live
  expect(r.elegidos).toContain("viva"); // live, kept even when it fails: reported
  expect(r.elegidos).not.toContain("trump");
  expect(r.elegidos).toContain("nvda-x");
  expect(r.elegidos).not.toContain("nvda-on");
  expect(r.elegidos).toHaveLength(15);
  const razon = (id: string) => r.excluidos.find((x) => x.id === id)?.razon ?? "";
  expect(razon("trump")).toContain("political");
  expect(razon("nvda-on")).toContain("nvda-x");
  expect(razon("aapl")).toContain("FAIL");
  expect(razon("m12")).toContain("12");
  expect(r.avisos.join()).toContain("viva");
});

test("choice: political memecoins only to reach 12", () => {
  const filas = [...Array.from({ length: 10 }, (_, i) => fila(`m${i}`, "memecoin")), fila("trump", "memecoin"), fila("melania", "memecoin"), fila("x", "memecoin", { veredicto: "FAIL" })];
  const r = elegir(filas, { objetivo: 20, memecoinsMax: 12, vivos: [], politicos: ["trump", "melania"] });
  expect(r.elegidos).toContain("trump");
  expect(r.elegidos).toContain("melania");
  const s = elegir(filas.slice(0, 11), { objetivo: 20, memecoinsMax: 10, vivos: [], politicos: ["trump"] });
  expect(s.elegidos).not.toContain("trump");
});
