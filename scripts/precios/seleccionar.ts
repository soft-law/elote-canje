/** Screens activos.json and writes seleccion/<date>.json and .md. Missing data is reported, never guessed. */
import activosJson from "./activos.json";
import type { Activo } from "./alimentador.ts";
import { CoinGecko, configDesdeEnv } from "./coingecko.ts";
import { multiplicadorVigente } from "./cotizar.ts";
import { aDecimal } from "./precio.ts";
import { leerMints } from "./solana.ts";

/**
 * Our own cut-offs, not an industry standard. Prizes are worth 5 to 75 USD, so they aim at "easy to price
 * and to sell", with ample margin. The liquidity and holder limits have not been tried on live data yet.
 */
export const UMBRALES = {
  memecoin: { liquidez: 1_000_000, volumen24h: 3_000_000, dias: 180, top10: 60 },
  accion: { liquidez: 500_000, volumen24h: 1_000_000, dias: 180, top10: null },
  /** A commodity token (gold): screened like a stock. */
  materia: { liquidez: 500_000, volumen24h: 1_000_000, dias: 180, top10: null },
} as const;
const PESOS = { liquidez: 30, volumen: 25, edad: 15, duenos: 20, autoridad: 10 };

export type Datos = {
  idCoincide: boolean; decimalesCoinciden: boolean;
  volumen24h: number | null; capitalizacion: number | null; vistoDesde: string | null;
  liquidez: number | null; top10: number | null; emision: boolean; congelar: boolean;
};
export type Evaluacion = { veredicto: "PASS" | "PROVISIONAL" | "FAIL"; puntaje: number; cobertura: number; razones: string[] };

/**
 * Score: liquidity and volume earn full weight at 5x their limit, holders earn (100 - top10)%, the rest is yes/no.
 * It is averaged over the criteria that had data; `cobertura` is the share of weight that did.
 */
export function evaluar(tipo: Activo["tipo"], d: Datos, ahoraMs: number): Evaluacion {
  const u = UMBRALES[tipo];
  const fallas: string[] = [], faltan: string[] = [], notas: string[] = [];
  let puntos = 0, con = 0, total = 0;
  const criterio = (peso: number, parte: number | null) => {
    total += peso;
    if (parte === null) return;
    con += peso;
    puntos += peso * Math.max(0, Math.min(1, parte));
  };
  const minimo = (nombre: string, peso: number, valor: number | null, limite: number) => {
    if (valor === null) faltan.push(`${nombre} not available`);
    else if (valor < limite) fallas.push(`${nombre} ${usd(valor)} under ${usd(limite)}`);
    criterio(peso, valor === null ? null : valor / (limite * 5));
  };

  if (!d.idCoincide) fallas.push("CoinGecko lists a different mint");
  if (!d.decimalesCoinciden) fallas.push("decimals differ from mainnet");
  minimo("liquidity", PESOS.liquidez, d.liquidez, u.liquidez);
  minimo("24h volume", PESOS.volumen, d.volumen24h, u.volumen24h);

  const dias = edadMinima(d.vistoDesde, ahoraMs);
  const viejo = dias !== null && dias >= u.dias;
  if (!viejo) faltan.push(dias === null ? "age not available" : `age not available (only ${dias} days provable)`);
  criterio(PESOS.edad, viejo ? 1 : null);

  if (u.top10 === null) {
    if (d.emision || d.congelar) notas.push("issuer keeps mint/freeze control (expected for a stock token)");
  } else {
    if (d.top10 === null) faltan.push("holder concentration not available");
    else if (d.top10 > u.top10) fallas.push(`top 10 wallets hold ${d.top10}%, over ${u.top10}%`);
    criterio(PESOS.duenos, d.top10 === null ? null : 1 - d.top10 / 100);
    if (d.emision) fallas.push("mint authority active");
    if (d.congelar) fallas.push("freeze authority active");
    criterio(PESOS.autoridad, d.emision || d.congelar ? 0 : 1);
  }
  return {
    veredicto: fallas.length ? "FAIL" : faltan.length ? "PROVISIONAL" : "PASS",
    puntaje: con ? Math.round((100 * puntos) / con) : 0,
    cobertura: Math.round((100 * con) / total),
    razones: [...fallas, ...faltan, ...notas],
  };
}

/** CoinGecko gives no launch date for these coins. Its oldest record (all-time high or low) proves a minimum age. */
const edadMinima = (desde: string | null, ahoraMs: number) => (desde ? Math.floor((ahoraMs - Date.parse(desde)) / 86_400_000) : null);
const usd = (n: number) => `$${n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1e3)}k`}`;
const nd = "not available";

async function main() {
  const activos = activosJson as Activo[];
  const cg = new CoinGecko(configDesdeEnv(process.env));
  const ids = activos.map((a) => a.id), mints = activos.map((a) => a.mint);
  const cadena = await leerMints(mints);
  const listados = await cg.mintsSolana(ids);
  const mercados = await cg.mercados(ids);
  const avisos: string[] = [];
  let liquidez = new Map<string, number | null>();
  const top10 = new Map<string, number | null>();
  if (cg.plan === "keyless") avisos.push("Keyless run: CoinGecko's /onchain endpoints answer 401 without a key, so liquidity and holder concentration are not available.");
  else {
    liquidez = await cg.liquidez(mints).catch((e) => (avisos.push(`liquidity: ${e.message}`), new Map()));
    for (const m of mints) top10.set(m, await cg.top10(m).catch((e) => (avisos.push(`holders ${m}: ${e.message}`), null)));
  }

  const ahora = new Date();
  const filas = activos.map((a) => {
    const c = cadena.get(a.mint)!;
    const m = mercados.get(a.id);
    const datos: Datos = {
      idCoincide: listados.get(a.id) === a.mint, decimalesCoinciden: c.decimales === a.decimales,
      volumen24h: m?.volumen24h ?? null, capitalizacion: m?.capitalizacion ?? null, vistoDesde: m?.vistoDesde ?? null,
      liquidez: liquidez.get(a.mint) ?? null, top10: top10.get(a.mint) ?? null, emision: c.emision, congelar: c.congelar,
    };
    return {
      simbolo: a.simbolo, id: a.id, tipo: a.tipo, mint: a.mint, ...evaluar(a.tipo, datos, ahora.getTime()), datos,
      cadena: { slot: c.slot, programa: c.programa, decimales: c.decimales, extensiones: c.extensiones, multiplicador: c.escala && aDecimal(multiplicadorVigente(c.escala, ahora.getTime() / 1000)) },
    };
  });

  const si = (b: boolean) => (b ? "yes" : "no");
  const md = [
    `# Asset screening, ${ahora.toISOString()}`, "", `Plan: ${cg.plan}. PROVISIONAL = nothing failed, but some data was missing.`, ...avisos.map((x) => `\n${x}`), "",
    "Market data: [Data provided by CoinGecko](https://www.coingecko.com). Mint/freeze authority and decimals: Solana mainnet RPC.", "",
    "| Asset | Result | Score | Data coverage | Liquidity | 24h volume | Age, at least | Top 10 | Mint / freeze authority | Reasons |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...filas.map(({ datos: d, ...f }) => {
      const dias = edadMinima(d.vistoDesde, ahora.getTime());
      return `| ${[f.simbolo, f.veredicto, f.puntaje, `${f.cobertura}%`, d.liquidez === null ? nd : usd(d.liquidez), d.volumen24h === null ? nd : usd(d.volumen24h), dias === null ? nd : `${dias} days`, d.top10 === null ? nd : `${d.top10}%`, `${si(d.emision)} / ${si(d.congelar)}`, f.razones.join("; ") || "all checks passed"].join(" | ")} |`;
    }), "",
  ].join("\n");
  const base = `${import.meta.dir}/seleccion/${ahora.toISOString().slice(0, 10)}-${cg.plan}`;
  await Bun.write(`${base}.json`, JSON.stringify({ generado: ahora.toISOString(), plan: cg.plan, umbrales: UMBRALES, pesos: PESOS, avisos, activos: filas }, null, 2) + "\n");
  await Bun.write(`${base}.md`, md);
  console.log(md);
}

if (import.meta.main) await main();
