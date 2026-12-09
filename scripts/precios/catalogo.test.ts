import { expect, test } from "bun:test";
import activos from "./activos.json";
import { activosDelCatalogo, catalogoDeSeleccion, fichaDe, type FilaSeleccion } from "./catalogo.ts";
import { MAQUINA } from "../montar/maquina4.ts";

const fila = (o: Partial<FilaSeleccion> & Pick<FilaSeleccion, "simbolo" | "id" | "mint">): FilaSeleccion => ({
  tipo: "memecoin", clase: "memecoin", nombre: o.simbolo, imagen: `https://img/${o.id}.png`, veredicto: "PASS",
  cadena: { programa: "spl-token", decimales: 6, extensiones: [] }, ...o,
});
const SEL = {
  eleccion: { elegidos: ["bonk", "pudgy-penguins", "circle-xstock"] },
  activos: [
    fila({ simbolo: "BONK", id: "bonk", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", nombre: "Bonk", cadena: { programa: "spl-token", decimales: 5, extensiones: [] } }),
    fila({ simbolo: "PENGU", id: "pudgy-penguins", mint: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", nombre: "Pudgy Penguins" }),
    fila({
      simbolo: "CRCLx", id: "circle-xstock", mint: "XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1", nombre: "Circle xStock", tipo: "accion", clase: "stock", rwaId: "circle-internet-group",
      cadena: { programa: "spl-token-2022", decimales: 8, extensiones: ["scaledUiAmountConfig", "pausableConfig"] },
    }),
    fila({ simbolo: "TRUMP", id: "official-trump", mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN", veredicto: "FAIL" }),
  ],
};

test("the catalog is the chosen assets, with the real token's shape", () => {
  const c = catalogoDeSeleccion(SEL);
  expect(c.map((a) => a.simbolo)).toEqual(["BONK", "PENGU", "CRCLx"]);
  const crcl = c[2]!;
  expect(crcl).toMatchObject({ tipo: "accion", clase: "stock", decimales: 8, token2022: true, expo: -12, rwaId: "circle-internet-group", nombreEn: "Circle (tokenized stock)", nombreEs: "Circle (acción tokenizada)" });
  expect(c[1]).toMatchObject({ token2022: false, expo: -15, decimales: 6, nombreEn: "Pudgy Penguins", logo: "https://img/pudgy-penguins.png" });
});

test("activos.json: live entries keep their numbers, the chosen are fed, the rest stay listed and not fed", () => {
  const nuevo = activosDelCatalogo(activos as never, catalogoDeSeleccion(SEL));
  const viejo = (s: string) => activos.find((a) => a.simbolo === s)!;
  expect(nuevo.find((a) => a.simbolo === "BONK") as unknown).toEqual({ ...viejo("BONK"), alimentar: true });
  expect(nuevo.find((a) => a.simbolo === "WIF")!.alimentar).toBe(false); // not chosen in this sample
  expect(nuevo.find((a) => a.simbolo === "PENGU")).toMatchObject({ id: "pudgy-penguins", alimentar: true, expo: -15, decimales: 6 });
  expect(nuevo.find((a) => a.simbolo === "CRCLx")).toMatchObject({ tipo: "accion", rwaId: "circle-internet-group", alimentar: true, expo: -12 });
  expect(nuevo.slice(0, activos.length).map((a) => a.simbolo)).toEqual(activos.map((a) => a.simbolo));
});

test("a new asset's test token: shared seed (no machine prefix), its decimals and program, bounds by kind", () => {
  const [, pengu, crcl] = catalogoDeSeleccion(SEL);
  expect(fichaDe(pengu!)).toEqual({
    semilla: "elote-x-pengu", nombre: "Test Pudgy Penguins, no value", simbolo: "tPENGU", imita: pengu!.mint, decimales: 6,
    precio: { activo: "PENGU", maxJumpBps: 3_000, minBps: 6_000n, maxBps: 16_700n, libreUsd: 100_000_000_000n },
  });
  expect(fichaDe(crcl!)).toMatchObject({ semilla: "elote-x-crclx", nombre: "Test Circle, no value", simbolo: "tCRCL", decimales: 8, token2022: true, precio: { maxJumpBps: 1_500, minBps: 8_000n, maxBps: 12_500n } });
});

test("machine #4's seven tokens are unchanged: same seeds (so the same mints) and the same bounds", () => {
  const siete = MAQUINA.fichas.slice(0, 7);
  expect(siete.map((f) => f.semilla)).toEqual(["elote-m4-usdc", "elote-m4-bonk", "elote-m4-wif", "elote-m4-nvda", "elote-m4-xaut", "elote-m4-spy", "elote-m4-tsla"]);
  expect(siete.map((f) => [f.precio?.maxJumpBps, f.precio?.minBps, f.precio?.maxBps])).toEqual([
    [undefined, undefined, undefined], [3000, 6000n, 16700n], [3000, 6000n, 16700n], [1500, 8000n, 12500n], [1500, 8000n, 12500n], [1500, 8000n, 12500n], [1500, 8000n, 12500n],
  ]);
  // The others come from the catalog, one per chosen asset not already a token of machine #4.
  const resto = MAQUINA.fichas.slice(7);
  for (const f of resto) expect(f.semilla.startsWith("elote-x-")).toBe(true);
  expect(new Set(MAQUINA.fichas.map((f) => f.imita)).size).toBe(MAQUINA.fichas.length);
});
