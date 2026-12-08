import { expect, test } from "bun:test";
import { MAQUINA } from "./maquina4.ts";
import { pendientes } from "./plan.ts";
import { PRUEBA } from "./prueba.ts";

test("the trial has real art, its own id and its own mints; machine #4's numbers otherwise", () => {
  expect(pendientes(PRUEBA)).toEqual([]);
  expect(PRUEBA.id).not.toBe(MAQUINA.id);
  for (const f of PRUEBA.fichas) expect(MAQUINA.fichas.some((x) => x.semilla === f.semilla)).toBe(false);
  expect(PRUEBA.premios.map((p) => [p.nombre, p.piezas, p.valor, p.vale])).toEqual(MAQUINA.premios.map((p) => [p.nombre, p.piezas, p.valor, p.vale]));
  expect(PRUEBA.multiplicarPiezas).toBe(1);
  for (const p of PRUEBA.premios) expect(p.uri.length).toBeLessThanOrEqual(128);
});
