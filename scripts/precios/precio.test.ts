import { expect, test } from "bun:test";
import { aDecimal, aExponente, comparar, leerJsonExacto, leerPrecio, aCadena } from "./precio.ts";

test("numbers keep their exact text", () => {
  expect(leerPrecio("1.93e-06")).toEqual({ mantisa: 193n, exponente: -8 });
  // bytes captured from the live API on 2026-12-08
  expect(leerPrecio("1.9355564167617787e-06")).toEqual({ mantisa: 19355564167617787n, exponente: -22 });
  expect(leerPrecio("134.14222710312382")).toEqual({ mantisa: 13414222710312382n, exponente: -14 });
  expect(leerPrecio("1200")).toEqual({ mantisa: 12n, exponente: 2 });
  expect(leerPrecio("0.1230070")).toEqual({ mantisa: 123007n, exponente: -6 });
  expect(leerPrecio("0")).toEqual({ mantisa: 0n, exponente: 0 });
});

test("rejects anything that is not a plain non-negative decimal", () => {
  for (const malo of ["-1", "", "NaN", "Infinity", "1,2", "0x10", " 1", "1e999"]) expect(() => leerPrecio(malo)).toThrow();
});

test("JSON reader turns numbers into text and leaves strings alone", () => {
  expect(leerJsonExacto('{"a":1.93e-06,"b":"x 1.5 \\" 2","c":[10,-2.50,null,true],"d":12345678901234567890}') as unknown).toEqual({
    a: "1.93e-06", b: 'x 1.5 " 2', c: ["10", "-2.50", null, true], d: "12345678901234567890",
  });
  expect(() => leerJsonExacto("<html>")).toThrow();
});

test("rescaling is explicit and rounds the way it is told", () => {
  const p = leerPrecio("1.9355564167617787e-06");
  expect(aExponente(p, -10, "abajo")).toEqual({ mantisa: 19355n, exponente: -10 });
  expect(aExponente(p, -10, "arriba")).toEqual({ mantisa: 19356n, exponente: -10 });
  expect(aExponente({ mantisa: 12n, exponente: 2 }, -1, "arriba")).toEqual({ mantisa: 12000n, exponente: -1 });
});

test("on-chain form: fixed exponent, rounded up, fits u64", () => {
  expect(aCadena(leerPrecio("1.9355564167617787e-06"), -15)).toBe(1935556417n);
  expect(aCadena(leerPrecio("1.93e-06"), -15)).toBe(1930000000n);
  expect(aCadena(leerPrecio("134.14"), -12)).toBe(134140000000000n);
  expect(() => aCadena(leerPrecio("20000"), -15)).toThrow("u64");
});

test("text and order", () => {
  expect(aDecimal(leerPrecio("1.93e-06"))).toBe("0.00000193");
  expect(aDecimal({ mantisa: 12n, exponente: 2 })).toBe("1200");
  expect(aDecimal(leerPrecio("134.14"))).toBe("134.14");
  expect(comparar(leerPrecio("0.2"), leerPrecio("0.19"))).toBe(1);
  expect(comparar(leerPrecio("10"), leerPrecio("10.0"))).toBe(0);
});
