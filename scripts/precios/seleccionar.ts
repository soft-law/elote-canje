/**
 * Screens CoinGecko's own lists (the Solana memecoin category, the largest tokenized stocks, ETFs and commodities
 * with a Solana mint) plus activos.json, and writes seleccion/<date>-<plan>.json and .md with what passed and the
 * choice of exchange assets. Missing data is reported, never guessed.
 */
import activosJson from "./activos.json";
import type { Activo } from "./alimentador.ts";
import { CoinGecko, configDesdeEnv } from "./coingecko.ts";
import { multiplicadorVigente } from "./cotizar.ts";
import { aDecimal } from "./precio.ts";
import { leerMints, type Extension } from "./solana.ts";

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
  /** Mint extensions the desk refuses (src/mint.rs). */
  rechazadas?: string[];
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
  if (d.rechazadas?.length) fallas.push(`the desk refuses its mint extensions: ${d.rechazadas.join(", ")}`);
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


/** The desk's allow-list of mint extensions, as src/mint.rs, in the RPC's jsonParsed names. */
const PERMITIDAS = new Set([
  "scaledUiAmountConfig", "pausableConfig", "permanentDelegate", "metadataPointer", "tokenMetadata",
  "groupPointer", "tokenGroup", "groupMemberPointer", "tokenGroupMember", "confidentialTransferMint",
]);
export function extensionesRechazadas(ext: Extension[]): string[] {
  return ext.filter((e) => {
    if (PERMITIDAS.has(e.extension)) return false;
    if (e.extension === "defaultAccountState") return e.state?.accountState !== "initialized";
    if (e.extension === "transferHook") return !!e.state?.programId;
    return true;
  }).map((e) => e.extension);
}

/** Decimals the desk accepts (MAX_DECIMALS in price.rs). */
const DECIMALES_MAX = 12;

export const tipoDeClase = (clase: string): Activo["tipo"] => (clase === "commodity" ? "materia" : "accion");
/** NVDAx as xStocks writes it; otherwise CoinGecko's symbol in capitals, letters and digits only. */
export function simboloDeCoinGecko(simbolo: string, emisor?: string): string {
  const limpio = simbolo.replace(/[^a-z0-9]/gi, "");
  return emisor === "xstocks-ecosystem" && /x$/i.test(limpio) ? `${limpio.slice(0, -1).toUpperCase()}x` : limpio.toUpperCase();
}

/** Memecoins with a political figure: added only if needed to reach the memecoin count. */
export const POLITICOS = ["official-trump", "melania-meme"];

export type Fila = {
  id: string; simbolo: string; tipo: Activo["tipo"]; veredicto: Evaluacion["veredicto"];
  capitalizacion: number | null; liquidez: number | null; rwaId?: string;
};
export type Eleccion = { elegidos: string[]; excluidos: { id: string; razon: string }[]; avisos: string[] };

/**
 * The exchange assets. Live ones stay (a failure is reported, not acted on). One token per tokenized asset, the
 * most liquid that passed. Memecoins that passed, by market cap, up to `memecoinsMax`; political ones only to reach
 * it. Then stocks, ETFs and commodities that passed, by market cap, up to `objetivo` in total.
 */
export function elegir(filas: Fila[], o: { objetivo: number; memecoinsMax: number; vivos: string[]; politicos: string[] }): Eleccion {
  const elegidos: string[] = [];
  const excluidos: Eleccion["excluidos"] = [];
  const avisos: string[] = [];
  const porCap = (a: Fila, b: Fila) => (b.capitalizacion ?? 0) - (a.capitalizacion ?? 0);
  for (const id of o.vivos) {
    const f = filas.find((x) => x.id === id);
    if (!f) continue;
    elegidos.push(id);
    if (f.veredicto !== "PASS") avisos.push(`${f.simbolo} (${id}) is live and did not pass today (${f.veredicto}): kept, review it`);
  }
  const resto = filas.filter((f) => !elegidos.includes(f.id));
  for (const f of resto.filter((f) => f.veredicto !== "PASS")) excluidos.push({ id: f.id, razon: `${f.veredicto} in the screen` });
  const pasan = resto.filter((f) => f.veredicto === "PASS");

  // One token per tokenized asset.
  const tomado = new Map<string, Fila>(filas.filter((f) => elegidos.includes(f.id) && f.rwaId).map((f) => [f.rwaId!, f]));
  const mejor = new Map<string, Fila>();
  for (const f of pasan.filter((f) => f.rwaId && !tomado.has(f.rwaId)))
    if ((f.liquidez ?? 0) > (mejor.get(f.rwaId!)?.liquidez ?? -1)) mejor.set(f.rwaId!, f);
  const unicos = pasan.filter((f) => {
    if (!f.rwaId) return true;
    const otro = tomado.get(f.rwaId) ?? mejor.get(f.rwaId)!;
    if (otro.id === f.id) return true;
    excluidos.push({ id: f.id, razon: `same asset as ${otro.id}, which is ${tomado.has(f.rwaId) ? "live" : "more liquid"}` });
    return false;
  });

  const memes = filas.filter((f) => elegidos.includes(f.id) && f.tipo === "memecoin").length;
  const candidatos = unicos.filter((f) => f.tipo === "memecoin").sort(porCap);
  const neutrales = candidatos.filter((f) => !o.politicos.includes(f.id));
  const politicos = candidatos.filter((f) => o.politicos.includes(f.id));
  let lugar = o.memecoinsMax - memes;
  for (const f of neutrales) {
    if (lugar > 0) elegidos.push(f.id), lugar--;
    else excluidos.push({ id: f.id, razon: `memecoins already at ${o.memecoinsMax}` });
  }
  for (const f of politicos) {
    if (lugar > 0) elegidos.push(f.id), lugar--, avisos.push(`${f.simbolo} is a political memecoin, added to reach ${o.memecoinsMax}`);
    else excluidos.push({ id: f.id, razon: `political memecoin, not needed to reach ${o.memecoinsMax} memecoins` });
  }
  for (const f of unicos.filter((f) => f.tipo !== "memecoin").sort(porCap)) {
    if (elegidos.length < o.objetivo) elegidos.push(f.id);
    else excluidos.push({ id: f.id, razon: `target of ${o.objetivo} assets reached` });
  }
  return { elegidos, excluidos, avisos };
}

/** How many to look at: more than needed, since most fail. */
const MEMECOINS_VISTOS = 80;
const RWAS_VISTOS = 80;
/** Only these issuers: their Solana tokens are the ones with real pools. Others show a few thousand USD. */
const EMISORES = ["xstocks-ecosystem"];

async function main() {
  const cg = new CoinGecko(configDesdeEnv(process.env));
  const avisos: string[] = [];
  type Cand = { simbolo: string; id: string; tipo: Activo["tipo"]; mint: string; nombre: string; imagen: string | null; rwaId?: string; clase: string; emisor?: string; decimales?: number };
  const cands = new Map<string, Cand>();
  const poner = (c: Cand) => void (cands.has(c.id) || cands.set(c.id, c));
  for (const a of activosJson as Activo[])
    poner({ simbolo: a.simbolo, id: a.id, tipo: a.tipo, mint: a.mint, nombre: a.simbolo, imagen: null, rwaId: a.rwaId, clase: a.tipo === "memecoin" ? "memecoin" : a.tipo === "materia" ? "commodity" : "stock", decimales: a.decimales });

  // Memecoins: CoinGecko's Solana memecoin category; the mint from its coin list.
  const memes = await cg.categoria("solana-meme-coins", MEMECOINS_VISTOS);
  const listados = await cg.mintsSolana([...memes.map((m) => m.id), ...cands.keys()]);
  for (const m of memes) {
    const mint = listados.get(m.id);
    if (mint) poner({ simbolo: simboloDeCoinGecko(m.simbolo), id: m.id, tipo: "memecoin", mint, nombre: m.nombre, imagen: m.imagen, clase: "memecoin" });
    else avisos.push(`${m.id}: CoinGecko lists no Solana mint`);
  }
  // Tokenized stocks, ETFs and commodities: CoinGecko's RWA list, their tokens with a Solana mint.
  for (const r of await cg.rwas(RWAS_VISTOS)) {
    const tokens = await cg.tokensSolana(r.id);
    if (!tokens.length) avisos.push(`${r.id} (${r.clase}): no Solana token`);
    for (const t of tokens) {
      const viejo = [...cands.values()].find((c) => c.mint === t.mint);
      if (viejo) {
        viejo.rwaId ??= r.id;
        viejo.clase = r.clase;
        viejo.imagen ??= r.imagen;
        viejo.emisor = t.emisor;
        continue;
      }
      if (!EMISORES.includes(t.emisor) && t.id !== "tether-gold-tokens") continue;
      poner({ simbolo: simboloDeCoinGecko(t.simbolo, t.emisor), id: t.id, tipo: tipoDeClase(r.clase), mint: t.mint, nombre: t.nombre, imagen: r.imagen, rwaId: r.id, clase: r.clase, emisor: t.emisor });
    }
  }

  const todos = [...cands.values()];
  const ids = todos.map((a) => a.id), mints = todos.map((a) => a.mint);
  const cadena = await leerMints(mints);
  const deLista = await cg.mintsSolana(ids);
  const mercados = await cg.mercados(ids);
  let liquidez = new Map<string, number | null>();
  const top10 = new Map<string, number | null>();
  if (cg.plan === "keyless") avisos.push("Keyless run: CoinGecko's /onchain endpoints answer 401 without a key, so liquidity and holder concentration are not available.");
  else {
    liquidez = await cg.liquidez(mints).catch((e) => (avisos.push(`liquidity: ${e.message}`), new Map()));
    for (const a of todos) if (a.tipo === "memecoin") top10.set(a.mint, await cg.top10(a.mint).catch((e) => (avisos.push(`holders ${a.mint}: ${e.message}`), null)));
  }

  const ahora = new Date();
  const filas = todos.map((a) => {
    const c = cadena.get(a.mint) ?? null;
    const m = mercados.get(a.id);
    const datos: Datos = {
      idCoincide: deLista.get(a.id) === a.mint, decimalesCoinciden: !!c && (a.decimales === undefined || c.decimales === a.decimales) && c.decimales <= DECIMALES_MAX,
      volumen24h: m?.volumen24h ?? null, capitalizacion: m?.capitalizacion ?? null, vistoDesde: m?.vistoDesde ?? null,
      liquidez: liquidez.get(a.mint) ?? null, top10: top10.get(a.mint) ?? null, emision: c?.emision ?? true, congelar: c?.congelar ?? true,
      rechazadas: c ? extensionesRechazadas(c.detalle) : ["not a mint on mainnet"],
    };
    return {
      simbolo: a.simbolo, id: a.id, tipo: a.tipo, clase: a.clase, mint: a.mint, rwaId: a.rwaId, emisor: a.emisor,
      nombre: m?.nombre ?? a.nombre, imagen: m?.imagen ?? a.imagen, politico: POLITICOS.includes(a.id),
      ...evaluar(a.tipo, datos, ahora.getTime()), datos,
      cadena: c && { slot: c.slot, programa: c.programa, decimales: c.decimales, extensiones: c.extensiones, multiplicador: c.escala && aDecimal(multiplicadorVigente(c.escala, ahora.getTime() / 1000)) },
    };
  });
  const vivos = (activosJson as Activo[]).filter((a) => a.alimentar).map((a) => a.id);
  const eleccion = elegir(filas.map((f) => ({ ...f, capitalizacion: f.datos.capitalizacion, liquidez: f.datos.liquidez })), { objetivo: 20, memecoinsMax: 12, vivos, politicos: POLITICOS });

  const si = (b: boolean) => (b ? "yes" : "no");
  const elegida = (id: string) => (eleccion.elegidos.includes(id) ? "**chosen**" : eleccion.excluidos.find((x) => x.id === id)?.razon ?? "");
  const md = [
    `# Asset screening, ${ahora.toISOString()}`, "", `Plan: ${cg.plan}. PROVISIONAL = nothing failed, but some data was missing.`, "",
    `Candidates: CoinGecko's \`solana-meme-coins\` category (top ${MEMECOINS_VISTOS} by market cap), the top ${RWAS_VISTOS} tokenized assets of \`/rwas/markets\` with their xStocks Solana token (plus Tether Gold), and activos.json.`,
    "", `Chosen: ${eleccion.elegidos.length}. ${eleccion.avisos.join(" ")}`, ...avisos.map((x) => `\n${x}`), "",
    "Market data: [Data provided by CoinGecko](https://www.coingecko.com). Mint/freeze authority, decimals and extensions: Solana mainnet RPC.", "",
    "| Asset | Kind | Result | Choice | Score | Coverage | Liquidity | 24h volume | Age, at least | Top 10 | Mint / freeze authority | Reasons |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...filas.map(({ datos: d, ...f }) => {
      const dias = edadMinima(d.vistoDesde, ahora.getTime());
      return `| ${[`${f.simbolo} (${f.id})`, f.clase, f.veredicto, elegida(f.id), f.puntaje, `${f.cobertura}%`, d.liquidez === null ? nd : usd(d.liquidez), d.volumen24h === null ? nd : usd(d.volumen24h), dias === null ? nd : `${dias} days`, d.top10 === null ? nd : `${d.top10}%`, `${si(d.emision)} / ${si(d.congelar)}`, f.razones.join("; ") || "all checks passed"].join(" | ")} |`;
    }), "",
  ].join("\n");
  const base = `${import.meta.dir}/seleccion/${ahora.toISOString().slice(0, 10)}-${cg.plan}`;
  await Bun.write(`${base}.json`, JSON.stringify({ generado: ahora.toISOString(), plan: cg.plan, umbrales: UMBRALES, pesos: PESOS, avisos, eleccion, activos: filas }, null, 2) + "\n");
  await Bun.write(`${base}.md`, md);
  console.log(md);
}

if (import.meta.main) await main();
