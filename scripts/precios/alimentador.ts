/** Price feeder: CoinGecko -> checks -> posts -> `publicar`. Run with --help for usage. */
import activosJson from "./activos.json";
import { CoinGecko, ErrorConfig, configDesdeEnv, type Observacion, type Referencia } from "./coingecko.ts";
import { aCadena, aDecimal, leerPrecio, por } from "./precio.ts";
import { primaBps } from "./cotizar.ts";

export type Activo = {
  simbolo: string; id: string; tipo: "memecoin" | "accion"; mint: string; decimales: number; alimentar: boolean; rwaId?: string;
  /** Must equal the `expo` the asset is registered with in the program. */
  expo: number;
};
/** The fields of the program's `Price`, plus which asset it is for. `mirrors` is the real mainnet mint. */
export type Publicacion = {
  simbolo: string; mirrors: string; expo: number;
  price: bigint; reference: bigint; liquidityUsd: bigint; observedAt: number; multiplierBits: bigint;
  saltoRevisado: boolean;
};
export type Ultimo = { precio: bigint; observadoEn: number };
/** `multiplicador`: in force on the mint the desk pays with (not the mainnet one), as text. Absent = 1. */
export type EnCadena = { ultimo?: Ultimo; multiplicador?: string };
export type Deps = {
  precios: (ids: string[]) => Promise<Map<string, Observacion | null>>;
  referencia: (rwaId: string) => Promise<Referencia | null>;
  liquidez: (mints: string[]) => Promise<Map<string, number | null>>;
  /** Per symbol, read from the chain: a cron run keeps no memory. */
  enCadena: () => Promise<Map<string, EnCadena>>;
  publicar: (p: Publicacion[]) => Promise<void>;
  ahora: () => number;
};

export const SALIDA = { bien: 0, parcial: 1, nada: 2, config: 3, lectura: 4, publicacion: 5 } as const;
export const EDAD_MAX_S = 600;
const FUTURO_MAX_S = 60; // same as the program
export const SALTO_MAX_BPS = { memecoin: 3_000n, accion: 1_500n } as const;

/**
 * Returns the reason to refuse, or null. A real move past the jump limit stays refused until the authority
 * runs `configurar_activo`, which clears the last price (0) and with it the band, here and in the program.
 */
export function revisar(a: Activo, n: Ultimo, ultimo: Ultimo | undefined, ahora: number): string | null {
  if (n.precio <= 0n) return "price is zero";
  if (ahora - n.observadoEn > EDAD_MAX_S) return `stale: last updated ${ahora - n.observadoEn}s ago (limit ${EDAD_MAX_S}s)`;
  if (n.observadoEn - ahora > FUTURO_MAX_S) return "last_updated_at is in the future";
  if (!ultimo) return null;
  if (n.observadoEn < ultimo.observadoEn) return "older than the last post";
  const salto = n.precio > ultimo.precio ? n.precio - ultimo.precio : ultimo.precio - n.precio;
  const max = SALTO_MAX_BPS[a.tipo];
  if (ultimo.precio > 0n && salto * 10_000n > ultimo.precio * max) return `jump from ${ultimo.precio} to ${n.precio} is over ${max} bps`;
  return null;
}

export type Resultado = { salida: number; publicaciones: Publicacion[]; sinCambio: string[]; rechazos: { simbolo: string; razon: string }[]; error?: string };

export async function ciclo(activos: Activo[], deps: Deps): Promise<Resultado> {
  const r: Resultado = { salida: SALIDA.bien, publicaciones: [], sinCambio: [], rechazos: [] };
  let precios: Map<string, Observacion | null>, cadena: Map<string, EnCadena>;
  try {
    [precios, cadena] = await Promise.all([deps.precios(activos.map((a) => a.id)), deps.enCadena()]);
  } catch (e) {
    return { ...r, salida: SALIDA.lectura, error: mensaje(e) };
  }
  // Extras. Missing ones post as 0; if the asset has a floor or premium limit set, the program then refuses `cambiar`.
  const liquidez = await deps.liquidez(activos.map((a) => a.mint)).catch(() => new Map<string, number | null>());
  for (const a of activos) {
    try {
      const o = precios.get(a.id);
      if (!o) throw new Error("no price in the response");
      const { ultimo, multiplicador = "1" } = cadena.get(a.simbolo) ?? {};
      const m = leerPrecio(multiplicador);
      // CoinGecko prices one displayed token; the program wants USD per 10^decimals raw units. See cotizar.ts.
      const price = aCadena(por(o.usd, m), a.expo);
      const razon = revisar(a, { precio: price, observadoEn: o.actualizadoEn }, ultimo, deps.ahora());
      if (razon) throw new Error(razon);
      if (ultimo && ultimo.precio > 0n && ultimo.observadoEn === o.actualizadoEn) {
        r.sinCambio.push(a.simbolo); // CoinGecko's cache has not moved; the program only takes newer observations
        continue;
      }
      const ref = a.rwaId ? await deps.referencia(a.rwaId).catch(() => null) : null;
      r.publicaciones.push({
        simbolo: a.simbolo, mirrors: a.mint, expo: a.expo, price,
        reference: ref ? aCadena(por(ref.precio, m), a.expo) : 0n,
        liquidityUsd: BigInt(Math.floor(liquidez.get(a.mint) ?? 0)),
        observedAt: o.actualizadoEn, multiplierBits: bitsF64(multiplicador), saltoRevisado: !!ultimo && ultimo.precio > 0n,
      });
    } catch (e) {
      r.rechazos.push({ simbolo: a.simbolo, razon: mensaje(e) });
    }
  }
  if (r.publicaciones.length) {
    try {
      await deps.publicar(r.publicaciones);
    } catch (e) {
      return { ...r, salida: SALIDA.publicacion, error: mensaje(e) };
    }
  }
  if (r.rechazos.length) r.salida = r.rechazos.length === activos.length ? SALIDA.nada : SALIDA.parcial;
  return r;
}
const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const bitsF64 = (texto: string) => new BigUint64Array(new Float64Array([Number(texto)]).buffer)[0]!;

const AYUDA = `bun alimentador.ts --dry-run [--once] [--activos=BONK,WIF] [--intervalo=60]
  --dry-run    print what would be posted; nothing is sent
  --once       one cycle, then exit with its code (for cron)
  --activos    symbols from activos.json (default: those with "alimentar": true)
  --intervalo  seconds between cycles, 30 or more (default 60)
exit codes: 0 all posted or unchanged, 1 some refused, 2 all refused, 3 configuration, 4 read failed, 5 publish failed`;

export function leerArgs(args: string[]) {
  const o = { simular: false, una: false, ayuda: false, activos: undefined as string[] | undefined, intervalo: 60 };
  for (const a of args) {
    const [k, v = ""] = a.split("=", 2);
    if (a === "--dry-run") o.simular = true;
    else if (a === "--once") o.una = true;
    else if (a === "--help") o.ayuda = true;
    else if (k === "--activos" && v) o.activos = v.split(",");
    else if (k === "--intervalo" && Number(v) >= 30) o.intervalo = Number(v);
    else throw new ErrorConfig(`bad argument: ${a}`);
  }
  return o;
}

async function main(): Promise<number> {
  const args = leerArgs(process.argv.slice(2));
  if (args.ayuda) return console.log(AYUDA), SALIDA.bien;
  const todos = activosJson as Activo[];
  for (const s of args.activos ?? []) if (!todos.some((a) => a.simbolo === s)) throw new ErrorConfig(`unknown symbol: ${s}`);
  const activos = todos.filter((a) => (args.activos ? args.activos.includes(a.simbolo) : a.alimentar));
  // Wire the program client here: `enCadena` reads each Activo account and its mint, `publicar` sends post_price.
  if (!args.simular) throw new ErrorConfig("on-chain publishing is not wired yet; use --dry-run");
  const cg = new CoinGecko(configDesdeEnv(process.env));
  const ahora = () => Math.floor(Date.now() / 1000);
  const deps: Deps = {
    precios: (ids) => cg.precios(ids),
    referencia: (rwaId) => cg.referencia(rwaId, ahora()),
    liquidez: async (mints) => (cg.plan === "keyless" ? new Map() : cg.liquidez(mints)),
    enCadena: async () => new Map(),
    publicar: async () => {},
    ahora,
  };
  for (;;) {
    const r = await ciclo(activos, deps);
    const t = ahora();
    console.log(`${new Date(t * 1000).toISOString()} plan=${cg.plan} DRY RUN, nothing sent (multiplier 1, as on a plain test mint)`);
    for (const p of r.publicaciones) {
      const ver = (n: bigint) => aDecimal({ mantisa: n, exponente: p.expo });
      console.log(`  would post ${p.simbolo}: price ${p.price} (${ver(p.price)} USD, expo ${p.expo}), observed ${t - p.observedAt}s ago, mirrors ${p.mirrors}`);
      console.log(`    liquidity_usd ${p.liquidityUsd || "0 (not available)"}; jump check ${p.saltoRevisado ? "passed" : "skipped, no last post"}`);
      if (activos.find((a) => a.simbolo === p.simbolo)?.rwaId)
        console.log(p.reference ? `    reference ${ver(p.reference)} (median perpetual index, a proxy): ${primaBps({ mantisa: p.price, exponente: 0 }, { mantisa: p.reference, exponente: 0 })} bps` : "    reference 0 (not available)");
    }
    for (const x of r.rechazos) console.log(`  REFUSED ${x.simbolo}: ${x.razon}`);
    if (r.error) console.error(`  ERROR ${r.error}`);
    if (args.una) return r.salida;
    await Bun.sleep(args.intervalo * 1000);
  }
}

if (import.meta.main)
  process.exitCode = await main().catch((e) => {
    console.error(mensaje(e));
    return e instanceof ErrorConfig ? SALIDA.config : SALIDA.lectura;
  });
