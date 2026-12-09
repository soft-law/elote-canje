/**
 * The exchange assets, generated from a screening (seleccion/<date>-<plan>.json). One list feeds:
 * the test mints and their registration (montar, through maquina4.ts), the feeder (activos.json) and the web's export
 * (scripts/montar/exportar.ts). Run: bun catalogo.ts [seleccion/<file>.json]. Writes catalogo.json and activos.json.
 */
import { readdirSync } from "node:fs";
import type { Activo } from "./alimentador.ts";
import type { Ficha } from "../montar/maquina4.ts";

export type FilaSeleccion = {
  simbolo: string; id: string; tipo: Activo["tipo"]; clase: string; mint: string; nombre: string; imagen: string | null;
  veredicto: string; rwaId?: string; emisor?: string;
  cadena: { programa: string; decimales: number; extensiones: string[] } | null;
};
export type Seleccion = { eleccion: { elegidos: string[] }; activos: FilaSeleccion[] };

export type ActivoCatalogo = {
  simbolo: string; id: string; rwaId?: string; tipo: Activo["tipo"];
  /** memecoin, stock, etf or commodity. */
  clase: string;
  nombreEn: string; nombreEs: string;
  /** The real Solana mainnet mint, its decimals and program. */
  mint: string; decimales: number; token2022: boolean;
  /** Fixed per kind: what the program stores prices with. */
  expo: number;
  logo: string | null;
};

const EXPO = { memecoin: -15, accion: -12, materia: -12 } as const;
const SUFIJO = {
  stock: ["tokenized stock", "acción tokenizada"], etf: ["tokenized ETF", "ETF tokenizado"], commodity: ["tokenized gold", "oro tokenizado"],
} as Record<string, [string, string]>;
/** "Circle xStock" -> "Circle", "Tether Gold Tokens" -> "Tether Gold". */
const base = (nombre: string) => nombre.replace(/\s+(xStocks?|Tokens?)$/i, "").trim();

export function catalogoDeSeleccion(s: Seleccion): ActivoCatalogo[] {
  return s.eleccion.elegidos.map((id) => {
    const f = s.activos.find((a) => a.id === id);
    if (!f?.cadena) throw new Error(`${id} was chosen but has no mainnet mint data`);
    const sufijo = SUFIJO[f.clase];
    return {
      simbolo: f.simbolo, id: f.id, ...(f.rwaId && { rwaId: f.rwaId }), tipo: f.tipo, clase: f.clase,
      nombreEn: sufijo ? `${base(f.nombre)} (${sufijo[0]})` : f.nombre, nombreEs: sufijo ? `${base(f.nombre)} (${sufijo[1]})` : f.nombre,
      mint: f.mint, decimales: f.cadena.decimales, token2022: f.cadena.programa === "spl-token-2022", expo: EXPO[f.tipo], logo: f.imagen,
    };
  });
}

/** activos.json for the feeder: entries already there keep their numbers; only the chosen are fed. New ones at the end. */
export function activosDelCatalogo(actuales: Activo[], catalogo: ActivoCatalogo[]): Activo[] {
  const elegido = new Set(catalogo.map((a) => a.mint));
  const viejos = actuales.map((a) => ({ ...a, alimentar: elegido.has(a.mint) }));
  const nuevos = catalogo
    .filter((c) => !actuales.some((a) => a.mint === c.mint))
    .map((c): Activo => ({ simbolo: c.simbolo, id: c.id, ...(c.rwaId && { rwaId: c.rwaId }), tipo: c.tipo, mint: c.mint, decimales: c.decimales, expo: c.expo, alimentar: true }));
  return [...viejos, ...nuevos];
}

const USDC = 1_000_000n;
/**
 * The test token of a catalog asset, for any desk. The seed has no machine prefix, so every desk shares one test
 * mint per asset (only USDC must differ). Bounds as machine #4's: memecoins 0.6x to 1.67x, the rest 0.8x to 1.25x.
 */
export function fichaDe(a: ActivoCatalogo): Ficha {
  const corto = a.token2022 && /x$/.test(a.simbolo) ? a.simbolo.slice(0, -1) : a.simbolo;
  let nombre = base(a.nombreEn.replace(/\s*\(.*\)$/, ""));
  while (new TextEncoder().encode(`Test ${nombre}, no value`).length > 32) nombre = nombre.slice(0, -1);
  const meme = a.tipo === "memecoin";
  return {
    semilla: `elote-x-${a.simbolo.toLowerCase()}`, nombre: `Test ${nombre}, no value`, simbolo: `t${corto}`.slice(0, 10), imita: a.mint, decimales: a.decimales,
    ...(a.token2022 && { token2022: true }),
    precio: { activo: a.simbolo, maxJumpBps: meme ? 3_000 : 1_500, minBps: meme ? 6_000n : 8_000n, maxBps: meme ? 16_700n : 12_500n, libreUsd: 100_000n * USDC },
  };
}

if (import.meta.main) {
  const dir = `${import.meta.dir}/seleccion`;
  const ruta = process.argv[2] ?? `${dir}/${readdirSync(dir).filter((f) => f.endsWith("-pro.json")).sort().at(-1)}`;
  const catalogo = catalogoDeSeleccion(JSON.parse(await Bun.file(ruta).text()));
  const actuales = JSON.parse(await Bun.file(`${import.meta.dir}/activos.json`).text()) as Activo[];
  await Bun.write(`${import.meta.dir}/catalogo.json`, `${JSON.stringify({ fuente: ruta.slice(ruta.indexOf("seleccion/")), activos: catalogo }, null, 2)}\n`);
  const nuevo = activosDelCatalogo(actuales, catalogo);
  await Bun.write(`${import.meta.dir}/activos.json`, `[\n${nuevo.map((a) => `  ${JSON.stringify(a).replaceAll('","', '", "').replaceAll(',"', ', "').replaceAll('":', '": ').replace(/^\{/, "{ ").replace(/\}$/, " }")}`).join(",\n")}\n]\n`);
  console.log(`${catalogo.length} assets from ${ruta}: ${catalogo.map((a) => a.simbolo).join(", ")}`);
}
