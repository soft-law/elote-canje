import { expect, test } from "bun:test";
import { MAQUINA } from "./maquina4.ts";
import { pendientes } from "./plan.ts";
import { PRUEBA } from "./prueba.ts";

test("the trial has real art, its own id and its own mints for machine #4's seven; catalog assets share one mint", () => {
  expect(pendientes(PRUEBA)).toEqual([]);
  expect(PRUEBA.id).not.toBe(MAQUINA.id);
  for (const f of PRUEBA.fichas.slice(0, 7)) expect(MAQUINA.fichas.some((x) => x.semilla === f.semilla)).toBe(false);
  expect(PRUEBA.fichas.slice(7)).toEqual(MAQUINA.fichas.slice(7));
  expect(PRUEBA.premios.map((p) => [p.nombre, p.piezas, p.valor, p.vale])).toEqual(MAQUINA.premios.map((p) => [p.nombre, p.piezas, p.valor, p.vale]));
  expect(PRUEBA.multiplicarPiezas).toBe(1);
  for (const p of PRUEBA.premios) expect(p.uri.length).toBeLessThanOrEqual(128);
});
