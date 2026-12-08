import { expect, test } from "bun:test";
import { SALIDA, ciclo, leerArgs, revisar, type Activo, type EnCadena, type Publicacion } from "./alimentador.ts";
import { leerPrecio } from "./precio.ts";

const AHORA = 1_796_715_600;
const bonk: Activo = { simbolo: "BONK", id: "bonk", tipo: "memecoin", mint: "B", decimales: 5, expo: -15, alimentar: true };
const nvda: Activo = { simbolo: "NVDAx", id: "nvidia-xstock", rwaId: "nvidia", tipo: "accion", mint: "N", decimales: 8, expo: -12, alimentar: true };
const UNO_BITS = 0x3ff0000000000000n;
const previo = (precio: bigint, observadoEn = AHORA - 600) => ({ precio, observadoEn });

test("sanity checks", () => {
  const ok = { precio: 100n, observadoEn: AHORA - 30 };
  expect(revisar(bonk, ok, undefined, AHORA)).toBeNull();
  expect(revisar(bonk, { ...ok, precio: 0n }, undefined, AHORA)).toContain("zero");
  expect(revisar(bonk, { ...ok, observadoEn: AHORA - 601 }, undefined, AHORA)).toContain("stale");
  expect(revisar(bonk, { ...ok, observadoEn: AHORA + 61 }, undefined, AHORA)).toContain("future");
  expect(revisar(bonk, ok, previo(100n, AHORA - 29), AHORA)).toContain("older");
});

test("jump limit per kind, inclusive, both directions; a reset price (0) has no band", () => {
  const r = (a: Activo, p: bigint, antes: bigint) => revisar(a, { precio: p, observadoEn: AHORA }, previo(antes), AHORA);
  expect(r(bonk, 13_000n, 10_000n)).toBeNull();
  expect(r(bonk, 13_001n, 10_000n)).toContain("jump");
  expect(r(bonk, 6_999n, 10_000n)).toContain("jump");
  expect(r(nvda, 11_501n, 10_000n)).toContain("jump");
  expect(r(nvda, 99_999n, 0n)).toBeNull();
});

const obs = (usd: string, en = AHORA - 30) => ({ usd: leerPrecio(usd), actualizadoEn: en });
const correr = (precios: Record<string, ReturnType<typeof obs>>, extra: object = {}) => {
  const enviados: Publicacion[][] = [];
  return ciclo([bonk, nvda], {
    precios: async (ids) => new Map(ids.map((i) => [i, precios[i] ?? null])),
    referencia: async () => ({ precio: leerPrecio("134"), mercados: 9 }),
    liquidez: async () => new Map([["B", 1234567.9]]),
    enCadena: async () => new Map<string, EnCadena>(),
    publicar: async (p) => void enviados.push(p),
    ahora: () => AHORA,
    ...extra,
  }).then((r) => ({ ...r, enviados }));
};
const dos = { bonk: obs("1.9355564167617787e-06"), "nvidia-xstock": obs("134.14") };

test("builds the program's Price fields", async () => {
  const r = await correr(dos);
  expect(r.salida).toBe(SALIDA.bien);
  expect(r.enviados[0]).toEqual([
    { simbolo: "BONK", mirrors: "B", expo: -15, price: 1935556417n, reference: 0n, liquidityUsd: 1234567n, observedAt: AHORA - 30, multiplierBits: UNO_BITS, saltoRevisado: false },
    { simbolo: "NVDAx", mirrors: "N", expo: -12, price: 134140000000000n, reference: 134000000000000n, liquidityUsd: 0n, observedAt: AHORA - 30, multiplierBits: UNO_BITS, saltoRevisado: false },
  ]);
});

test("a scaled mint: price and reference include its multiplier", async () => {
  const r = await correr(dos, { enCadena: async () => new Map([["NVDAx", { multiplicador: "1.5" }]]) });
  expect(r.enviados[0]![1]).toMatchObject({ price: 201210000000000n, reference: 201000000000000n, multiplierBits: 0x3ff8000000000000n });
});

test("extras that fail post as 0, which the program treats as missing", async () => {
  const falla = async () => { throw new Error("x"); };
  const r = await correr(dos, { referencia: falla, liquidez: falla });
  expect(r.salida).toBe(SALIDA.bien);
  expect(r.enviados[0]!.map((p) => [p.reference, p.liquidityUsd])).toEqual([[0n, 0n], [0n, 0n]]);
});

test("exit codes", async () => {
  const falla = async () => { throw new Error("x"); };
  const parte = await correr({ ...dos, bonk: obs("0") });
  expect(parte.salida).toBe(SALIDA.parcial);
  expect(parte.enviados[0]!.map((p) => p.simbolo)).toEqual(["NVDAx"]);
  const nada = await correr({});
  expect(nada.salida).toBe(SALIDA.nada);
  expect(nada.enviados).toEqual([]);
  // one price that cannot be encoded must not stop the other
  expect((await correr({ ...dos, bonk: obs("99999") })).salida).toBe(SALIDA.parcial);
  expect((await correr(dos, { precios: falla })).salida).toBe(SALIDA.lectura);
  expect((await correr(dos, { enCadena: falla })).salida).toBe(SALIDA.lectura);
  expect((await correr(dos, { publicar: falla })).salida).toBe(SALIDA.publicacion);
});

test("the same observation again is skipped, not an error", async () => {
  const ultimo = { precio: 134140000000000n, observadoEn: AHORA - 30 };
  const bonkUltimo = { precio: 1935556417n, observadoEn: AHORA - 30 };
  const r = await correr(dos, { enCadena: async () => new Map([["NVDAx", { ultimo }], ["BONK", { ultimo: bonkUltimo }]]) });
  expect(r).toMatchObject({ salida: SALIDA.bien, sinCambio: ["BONK", "NVDAx"], enviados: [] });
});

test("arguments", () => {
  expect(leerArgs(["--dry-run", "--once", "--activos=BONK,WIF"])).toMatchObject({ simular: true, una: true, activos: ["BONK", "WIF"] });
  expect(() => leerArgs(["--dryrun"])).toThrow();
  expect(() => leerArgs(["--intervalo=5"])).toThrow();
});
