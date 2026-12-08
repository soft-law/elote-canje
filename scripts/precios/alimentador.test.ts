import { expect, test } from "bun:test";
import { SALIDA, ciclo, leerArgs, publicarUnoPorUno, revisar, type Activo, type EnCadena, type Publicacion } from "./alimentador.ts";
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

// ---------- wired to the desk: expo, bounds, age and band come from the Activo account ----------

const banda = (extra: Partial<NonNullable<EnCadena["mesa"]>> = {}) => ({
  expo: -15, price: { price: 900n, observedAt: BigInt(AHORA - 600) }, anchorPrice: 1_000n, anchorAt: BigInt(AHORA - 60),
  limits: { minPrice: 100n, maxPrice: 5_000n, maxJumpBps: 3_000, maxAgeSecs: 3_600 }, ...extra,
});
const conMesa = (precio: bigint, mesa = banda(), hace = 30, ultimo = previo(900n)) => revisar(bonk, { precio, observadoEn: AHORA - hace }, ultimo, AHORA, mesa);

test("the jump is measured from the hourly anchor, not from the last post", () => {
  expect(conMesa(1_300n)).toBeNull(); // 44% above the last post, 30% above the anchor
  expect(conMesa(1_301n)).toContain("band");
  expect(conMesa(699n)).toContain("band"); // 22% below the last post
});

test("the band widens by the hour, so a real crash recovers without the authority", () => {
  const hace = (s: number) => banda({ anchorAt: BigInt(AHORA - s) });
  expect(conMesa(1_600n, hace(7_199))).toContain("band");
  expect(conMesa(1_600n, hace(7_200))).toBeNull();
  expect(conMesa(100n, hace(3 * 3_600))).toBeNull();
});

test("bounds and age are the account's; a dropped price has bounds but no band", () => {
  expect(conMesa(99n, banda({ anchorAt: 0n }))).toContain("bounds");
  expect(conMesa(5_001n, banda({ anchorAt: 0n }))).toContain("bounds");
  expect(conMesa(1_000n, banda(), 601 - 2)).toBeNull();
  expect(conMesa(1_000n, banda(), 3_600, previo(900n, AHORA - 9_999))).toBeNull(); // older than the offline limit of 600s
  expect(conMesa(1_000n, banda(), 3_601, previo(900n, AHORA - 9_999))).toContain("stale");
  expect(conMesa(5_000n, banda({ price: { price: 0n, observedAt: 0n } }), 30, previo(0n))).toBeNull();
});

test("the account's exponent wins over activos.json", async () => {
  const mesa = banda({ expo: -12, price: { price: 0n, observedAt: 0n }, limits: { minPrice: 1n, maxPrice: 10n ** 18n, maxJumpBps: 1, maxAgeSecs: 3_600 } });
  const r = await correr(dos, { enCadena: async () => new Map([["BONK", { mesa }]]) });
  expect(r.enviados[0]![0]).toMatchObject({ simbolo: "BONK", expo: -12, price: 1_935_557n });
});

test("one post per transaction: a refused one does not stop the others", async () => {
  const p = (simbolo: string) => ({ simbolo }) as Publicacion;
  const vistos: string[] = [];
  const enviar = async (x: Publicacion) => {
    vistos.push(x.simbolo);
    if (x.simbolo === "WIF") throw new Error("PriceJump");
  };
  await expect(publicarUnoPorUno([p("BONK"), p("WIF"), p("NVDAx")], enviar)).rejects.toThrow("WIF: PriceJump");
  expect(vistos).toEqual(["BONK", "WIF", "NVDAx"]);
  await publicarUnoPorUno([p("BONK")], enviar);
});

// ---------- a rise past what the program accepts ----------

const alza = (usd: string, mesa: ReturnType<typeof banda>) =>
  correr({ bonk: obs(usd), "nvidia-xstock": dos["nvidia-xstock"] }, {
    enCadena: async () => new Map([["BONK", { mesa, ultimo: { precio: mesa.price.price, observadoEn: Number(mesa.price.observedAt) } }]]),
  }).then((r) => ({ salida: r.salida, post: r.publicaciones.find((p) => p.simbolo === "BONK"), razon: r.rechazos.find((x) => x.simbolo === "BONK")?.razon }));

test("a rise past the band or max_price posts the highest price allowed", async () => {
  const r = await alza("2000e-15", banda()); // real 2,000; band 1,300; last 900
  expect(r.post).toMatchObject({ price: 1_300n, precioReal: 2_000n });
  expect(r.salida).toBe(SALIDA.parcial); // someone should look
  const bajo = banda({ limits: { ...banda().limits, maxPrice: 1_100n } });
  expect((await alza("2000e-15", bajo)).post).toMatchObject({ price: 1_100n, precioReal: 2_000n });
  const justo = (await alza("1300e-15", banda())).post!;
  expect([justo.price, justo.precioReal]).toEqual([1_300n, undefined]);
});

test("it never refreshes or reopens a price that is too cheap", async () => {
  // Already at the limit: posting it again would keep the cheap price alive past max_age.
  const enTope = await alza("2000e-15", banda({ price: { price: 1_300n, observedAt: BigInt(AHORA - 600) } }));
  expect([enTope.post, enTope.razon]).toEqual([undefined, expect.stringContaining("band")]);
  // Stale or dropped: `cambiar` is already closed, and a limited price would reopen it.
  expect((await alza("2000e-15", banda({ price: { price: 900n, observedAt: BigInt(AHORA - 3_601) } }))).post).toBeUndefined();
  expect((await alza("6000e-15", banda({ price: { price: 0n, observedAt: 0n } }))).razon).toContain("bounds");
});

test("a fall past the band still waits for it to widen", async () => {
  const r = await alza("500e-15", banda());
  expect([r.post, r.razon]).toEqual([undefined, expect.stringContaining("band")]);
});

test("--estado", () => expect(leerArgs(["--estado"])).toMatchObject({ estado: true }));
