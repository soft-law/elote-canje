/** Price feeder: CoinGecko -> checks -> posts -> `publicar`. Run with --help for usage. */
import { fetchEncodedAccounts, type Address, type KeyPairSigner } from "@solana/kit";
import activosJson from "./activos.json";
import { CoinGecko, ErrorConfig, configDesdeEnv, type Observacion, type Referencia } from "./coingecko.ts";
import { aCadena, aDecimal, leerPrecio, por } from "./precio.ts";
import { primaBps } from "./cotizar.ts";
import { dentroDeBanda, precioTope, publicarPrecio, type Activo as ActivoEnCadena } from "../../client/src/index.ts";
import { leerMachine } from "../gacha.ts";
import { leerFichas, maquina, maquinaDe, type Ficha } from "../mesa.ts";
import { conectar, enSol, enlace, enviar, leerLlave, reloj, simular, type Red } from "../red.ts";

export type Activo = {
  simbolo: string; id: string; tipo: "memecoin" | "accion" | "materia"; mint: string; decimales: number; alimentar: boolean; rwaId?: string;
  /** What `montar` registers the asset with. Once registered, the account's own value is used. */
  expo: number;
};
/** The fields of the program's `Price`, plus which asset it is for. `mirrors` is the real mainnet mint. */
export type Publicacion = {
  simbolo: string; mirrors: string; expo: number;
  price: bigint; reference: bigint; liquidityUsd: bigint; observedAt: number; multiplierBits: bigint;
  saltoRevisado: boolean;
  /** Set when `price` is the highest the program accepts and the market is above it. */
  precioReal?: bigint;
};
export type Ultimo = { precio: bigint; observadoEn: number };
/** `multiplicador`: in force on the mint the desk pays with (not the mainnet one), as text. Absent = 1. */
export type EnCadena = { ultimo?: Ultimo; multiplicador?: string; mesa?: ReglasMesa };
/** The part of the program's `Activo` account that decides whether it takes a post. */
export type ReglasMesa = Pick<ActivoEnCadena, "expo" | "anchorPrice" | "anchorAt"> & {
  price: Pick<ActivoEnCadena["price"], "price" | "observedAt">;
  limits: Pick<ActivoEnCadena["limits"], "minPrice" | "maxPrice" | "maxJumpBps" | "maxAgeSecs">;
};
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
/** Without a desk (a dry run with no MAQUINA). With one, its account decides. */
export const EDAD_MAX_S = 600;
const FUTURO_MAX_S = 60; // same as the program
/** What `montar` registers as `max_age_secs`: the next cycle is planned against it. */
const EDAD_PRECIO_S = 3_600;
/** What `montar` registers as `max_jump_bps`. */
export const SALTO_MAX_BPS = { memecoin: 3_000n, accion: 1_500n, materia: 1_500n } as const;

/**
 * Returns the reason to refuse, or null. With `mesa` these are the program's own checks: bounds, age, and the
 * band around the hourly anchor, which widens by the hour. So a real move past it is posted some hours later.
 */
export function revisar(a: Activo, n: Ultimo, ultimo: Ultimo | undefined, ahora: number, mesa?: ReglasMesa): string | null {
  if (n.precio <= 0n) return "price is zero";
  const edadMax = mesa?.limits.maxAgeSecs ?? EDAD_MAX_S;
  if (ahora - n.observadoEn > edadMax) return `stale: last updated ${ahora - n.observadoEn}s ago (limit ${edadMax}s)`;
  if (n.observadoEn - ahora > FUTURO_MAX_S) return "last_updated_at is in the future";
  if (ultimo && n.observadoEn < ultimo.observadoEn) return "older than the last post";
  if (mesa) {
    const { minPrice, maxPrice, maxJumpBps } = mesa.limits;
    if (n.precio < minPrice || n.precio > maxPrice) return `${n.precio} is outside the bounds ${minPrice} to ${maxPrice}: only the authority can move them`;
    if (!dentroDeBanda(mesa as ActivoEnCadena, n.precio, BigInt(ahora)))
      return `${n.precio} is outside the band: ${maxJumpBps} bps an hour around ${mesa.anchorPrice}. It widens every hour`;
    return null;
  }
  if (!ultimo) return null;
  const salto = n.precio > ultimo.precio ? n.precio - ultimo.precio : ultimo.precio - n.precio;
  const max = SALTO_MAX_BPS[a.tipo];
  if (ultimo.precio > 0n && salto * 10_000n > ultimo.precio * max) return `jump from ${ultimo.precio} to ${n.precio} is over ${max} bps`;
  return null;
}

/**
 * A rise past the band or `max_price`: the highest price allowed, so holders do not keep exchanging at the old
 * cheap one. Only if that replaces a lower price still in use. At the limit already, posting again would keep the
 * cheap price alive; with a stale or dropped price, it would reopen `cambiar` at it. Then it waits, like a fall.
 */
export function limitarAlza(precio: bigint, mesa: ReglasMesa | undefined, ahora: number): bigint {
  if (!mesa) return precio;
  const tope = precioTope(mesa as ActivoEnCadena, BigInt(ahora));
  const enUso = mesa.price.price > 0n && ahora - Number(mesa.price.observedAt) <= mesa.limits.maxAgeSecs;
  return precio > tope && enUso && tope > mesa.price.price ? tope : precio;
}

/** One transaction per post, so a refused one does not drop the others. Throws at the end if any failed. */
export async function publicarUnoPorUno(ps: Publicacion[], enviarUno: (p: Publicacion) => Promise<void>): Promise<void> {
  const fallas: string[] = [];
  for (const p of ps) await enviarUno(p).catch((e) => void fallas.push(`${p.simbolo}: ${mensaje(e)}`));
  if (fallas.length) throw new Error(`not posted: ${fallas.join("; ")}`);
}

/**
 * Posts in batches of `n` (one transaction each, so one refusal drops its batch), and a refused batch again one post
 * per transaction, so a bad post does not stop the others. Throws at the end if any single post failed.
 */
export async function publicarEnLotes(
  ps: Publicacion[], n: number, enviarLote: (ps: Publicacion[]) => Promise<void>, enviarUno: (p: Publicacion) => Promise<void>,
): Promise<void> {
  const fallas: string[] = [];
  for (let i = 0; i < ps.length; i += Math.max(1, n)) {
    const lote = ps.slice(i, i + Math.max(1, n));
    try {
      await enviarLote(lote);
    } catch (e) {
      if (lote.length === 1) fallas.push(`${lote[0]!.simbolo}: ${mensaje(e)}`);
      else await publicarUnoPorUno(lote, enviarUno).catch((x) => void fallas.push(mensaje(x).replace(/^not posted: /, "")));
    }
  }
  if (fallas.length) throw new Error(`not posted: ${fallas.join("; ")}`);
}

/** A v1 transaction holds 4,096 bytes; 90% of it and 80% of 1.4M CU, at most 24 posts. */
const TOPE_LOTE = 24;
export type Medida = { cu: number; bytes: number };
/** Posts per transaction from the simulation of one post and of two: what one more post adds. */
export function tamanoDeLote(uno: Medida, dos: Medida | null): number {
  if (!dos) return 1;
  const bytes = Math.max(1, dos.bytes - uno.bytes), cu = Math.max(1, dos.cu - uno.cu);
  const fijo = uno.bytes - bytes;
  return Math.max(1, Math.min(TOPE_LOTE, Math.floor((4_096 * 0.9 - fijo) / bytes), Math.floor((1_400_000 * 0.8) / cu)));
}

/** Seconds before the next cycle. */
const MARGEN_S = 600;
const ESPERA_MIN_S = 60;
const REINTENTO_S = 120;
/**
 * The interval, but early enough that no posted price outlives `maxAge` (the program's age counts from CoinGecko's
 * observation, not from our post), with 10 minutes' margin. A price already expired is not waited for: only a newer
 * CoinGecko observation renews it. After a failed read or publish, 2 minutes.
 */
export function proximaEspera(o: { intervalo: number; observados: number[]; maxAge: number; ahora: number; fallo: boolean }): number {
  let espera = o.fallo ? Math.min(o.intervalo, REINTENTO_S) : o.intervalo;
  for (const en of o.observados) {
    const vence = en + o.maxAge - o.ahora;
    if (vence > 0) espera = Math.min(espera, vence - MARGEN_S);
  }
  return Math.max(ESPERA_MIN_S, espera);
}

/** Prices for every desk with one CoinGecko call per round: ids already fetched are served again until `olvidar`. */
export function conMemoria<T>(pedir: (ids: string[]) => Promise<Map<string, T>>) {
  let memoria = new Map<string, T>();
  const f = async (ids: string[]) => {
    const faltan = ids.filter((i) => !memoria.has(i));
    if (faltan.length) for (const [k, v] of await pedir(faltan)) memoria.set(k, v);
    return new Map(ids.map((i) => [i, memoria.get(i) as T]));
  };
  return Object.assign(f, { olvidar: () => void (memoria = new Map()) });
}

export type Resultado = {
  salida: number; publicaciones: Publicacion[]; sinCambio: string[]; rechazos: { simbolo: string; razon: string }[]; error?: string;
  /** CoinGecko's observation time of each price in force after the cycle: posted now, or already on chain. */
  observados: number[];
};

export async function ciclo(activos: Activo[], deps: Deps): Promise<Resultado> {
  const r: Resultado = { salida: SALIDA.bien, publicaciones: [], sinCambio: [], rechazos: [], observados: [] };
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
      const { ultimo, multiplicador = "1", mesa } = cadena.get(a.simbolo) ?? {};
      const expo = mesa?.expo ?? a.expo;
      const m = leerPrecio(multiplicador);
      // CoinGecko prices one displayed token; the program wants USD per 10^decimals raw units. See cotizar.ts.
      const real = aCadena(por(o.usd, m), expo);
      const price = limitarAlza(real, mesa, deps.ahora());
      const razon = revisar(a, { precio: price, observadoEn: o.actualizadoEn }, ultimo, deps.ahora(), mesa);
      if (razon) throw new Error(razon);
      if (ultimo && ultimo.precio > 0n && ultimo.observadoEn === o.actualizadoEn) {
        r.sinCambio.push(a.simbolo); // CoinGecko's cache has not moved; the program only takes newer observations
        continue;
      }
      const ref = a.rwaId ? await deps.referencia(a.rwaId).catch(() => null) : null;
      r.publicaciones.push({
        simbolo: a.simbolo, mirrors: a.mint, expo, price,
        reference: ref ? aCadena(por(ref.precio, m), expo) : 0n,
        liquidityUsd: BigInt(Math.floor(liquidez.get(a.mint) ?? 0)),
        observedAt: o.actualizadoEn, multiplierBits: bitsF64(multiplicador), saltoRevisado: !!ultimo && ultimo.precio > 0n,
        ...(price < real && { precioReal: real }),
      });
    } catch (e) {
      r.rechazos.push({ simbolo: a.simbolo, razon: mensaje(e) });
    }
  }
  const enCadena = (s: string) => cadena.get(s)?.ultimo;
  r.observados = activos.flatMap((a) => {
    const p = r.publicaciones.find((x) => x.simbolo === a.simbolo);
    const u = enCadena(a.simbolo);
    return p ? [p.observedAt] : u && u.precio > 0n ? [u.observadoEn] : [];
  });
  if (r.publicaciones.length) {
    try {
      await deps.publicar(r.publicaciones);
    } catch (e) {
      return { ...r, salida: SALIDA.publicacion, error: mensaje(e) };
    }
  }
  if (r.publicaciones.some((p) => p.precioReal)) r.salida = SALIDA.parcial;
  if (r.rechazos.length) r.salida = r.rechazos.length === activos.length ? SALIDA.nada : SALIDA.parcial;
  return r;
}
const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const bitsF64 = (texto: string) => new BigUint64Array(new Float64Array([Number(texto)]).buffer)[0]!;

const AYUDA = `bun alimentador.ts [--dry-run] [--once] [--activos=BONK,WIF] [--intervalo=60] [--despliegues=devnet,devnet-prueba]
  --estado     price ages, free inventory, machine stock and the feeder's SOL, then exit. Needs no key
  --dry-run    print what would be posted; nothing is sent. With a desk, each post is simulated
  --once       one cycle, then exit with its code (for cron)
  --activos    symbols from activos.json (default: those with "alimentar": true)
  --intervalo  seconds between cycles, 30 to 1800 (default 60). A cycle comes earlier if a posted price would
               otherwise expire (the program counts its age from CoinGecko's observation), and 2 minutes after a failure
  --despliegues  desks to feed, by their file in despliegues/ (default: MAQUINA, or despliegues/<network>.json).
               One CoinGecko call per round serves them all; posts go in batches sized from a simulation
env: ALIMENTADOR_KEYPAIR (the desk's feeder), MAQUINA (default: despliegues/<network>.json), SOLANA_RPC_URL (default: devnet),
     RED_LOCAL=1 for a local network. A dry run without ALIMENTADOR_KEYPAIR does not read the chain
exit codes: 0 all posted or unchanged, 1 some refused or limited, 2 all refused, 3 configuration, 4 read failed, 5 publish failed`;

export function leerArgs(args: string[]) {
  const o = { estado: false, simular: false, una: false, ayuda: false, activos: undefined as string[] | undefined, intervalo: 60, despliegues: undefined as string[] | undefined };
  for (const a of args) {
    const [k, v = ""] = a.split("=", 2);
    if (a === "--dry-run") o.simular = true;
    else if (a === "--estado") o.estado = true;
    else if (a === "--once") o.una = true;
    else if (a === "--help") o.ayuda = true;
    else if (k === "--activos" && v) o.activos = v.split(",");
    else if (k === "--intervalo" && Number(v) >= 30 && Number(v) <= 1_800) o.intervalo = Number(v);
    else if (k === "--despliegues" && /^[a-z0-9,-]+$/.test(v)) o.despliegues = v.split(",");
    else throw new ErrorConfig(`bad argument: ${a}`);
  }
  return o;
}

/** A desk this feeder posts to. Refuses one that names another feeder or lacks an asset. */
async function abrirMesa(red: Red, machine: Address, llave: KeyPairSigner, activos: Activo[], soloSimular: boolean) {
  const hechos = new Map<string, string>();
  let fichas = new Map<string, Ficha>();
  let lote = 0; // posts per transaction; measured on the first cycle with two posts
  const leer = async () => {
    const hora = await reloj(red);
    const r = await leerFichas(red, machine, hora);
    if (r.mesa.feeder !== llave.address) throw new Error(`the desk's feeder is ${r.mesa.feeder}, not ${llave.address}`);
    // Matched by the mainnet mint each test token stands for, as stored in its account.
    fichas = new Map(activos.map((a) => {
      const f = r.fichas.find((x) => x.activo.mirrors === a.mint);
      if (!f) throw new Error(`the desk of ${machine} has no token that mirrors ${a.simbolo}`);
      return [a.simbolo, f];
    }));
    const estado = new Map<string, EnCadena>([...fichas].map(([s, { activo, multiplier }]) => [
      s, { mesa: activo, multiplicador: String(multiplier.value), ultimo: { precio: activo.price.price, observadoEn: Number(activo.price.observedAt) } },
    ]));
    return { hora: Number(hora), estado };
  };
  const ix = (p: Publicacion) => publicarPrecio(llave, machine, fichas.get(p.simbolo)!.mint, { ...p, observedAt: BigInt(p.observedAt) });
  const enviarLote = async (ps: Publicacion[]) => {
    const ixs = await Promise.all(ps.map(ix));
    for (const p of ps) hechos.set(p.simbolo, "; REFUSED by the program");
    const s = await simular(red, llave, ixs); // throws on a refusal: nothing is sent
    const firma = soloSimular ? null : await enviar(red, llave, ixs);
    for (const p of ps)
      hechos.set(p.simbolo, `; ${firma ? `posted ${enlace(red, firma)}` : "simulated"} in a batch of ${ps.length} (${s.cu} CU, ${s.bytes} bytes)`);
  };
  const publicar = async (ps: Publicacion[]) => {
    hechos.clear();
    if (!lote && ps.length >= 2) {
      const medir = async (xs: Publicacion[]) => simular(red, llave, await Promise.all(xs.map(ix))).catch(() => null);
      const uno = await medir(ps.slice(0, 1));
      lote = uno ? tamanoDeLote(uno, await medir(ps.slice(0, 2))) : 0;
      if (lote) console.log(`  batch size ${lote}: one post ${uno!.cu} CU, ${uno!.bytes} bytes`);
    }
    return publicarEnLotes(ps, lote || 1, enviarLote, (p) => enviarLote([p]));
  };
  await leer();
  return { titulo: `${red.nombre} machine=${machine}`, leer, publicar, hechos };
}

/** The daily check. Exit 1 if something needs attention. */
async function estado(): Promise<number> {
  const red = await conectar();
  const machine = maquina(red);
  const hora = await reloj(red);
  const { mesa, fichas } = await leerFichas(red, machine, hora);
  const [cuenta, ...bovedas] = await fetchEncodedAccounts(red.rpc, [machine, ...fichas.map((f) => f.activo.vault)]);
  if (!cuenta!.exists) throw new Error(`there is no machine at ${machine}`);
  const m = leerMachine(cuenta!.data);
  const avisos: string[] = [];
  console.log(`${red.nombre} machine ${machine}: ${m.status}; desk ${mesa.armed ? "armed" : "NOT armed"}${mesa.paused ? ", PAUSED" : ""}`);
  if (m.status !== "open" || !mesa.armed || mesa.paused) avisos.push("the machine or the desk is not working");
  console.log("prices and free inventory for cambiar");
  fichas.forEach(({ simbolo, activo }, i) => {
    const { price, expo, limits, decimals, reserved } = activo;
    const b = bovedas[i]!;
    const tiene = b.exists ? Buffer.from(b.data).readBigUInt64LE(64) : 0n;
    const libre = tiene > reserved ? tiene - reserved : 0n;
    const usd = (libre * price.price) / 10n ** BigInt(decimals - expo);
    const edad = hora - price.observedAt;
    console.log(`  ${simbolo}: ${aDecimal({ mantisa: price.price, exponente: expo })} USD, ${price.price ? `${edad}s old` : "no price"} (limit ${limits.maxAgeSecs}s); free ${aDecimal({ mantisa: libre, exponente: -decimals })}, ${usd} USD`);
    if (!price.price || edad > limits.maxAgeSecs) avisos.push(`${simbolo} has no fresh price: cambiar refuses it`);
    if (tiene < reserved) avisos.push(`${simbolo}'s vault holds less than it owes`);
    if (usd < 1_000n) avisos.push(`${simbolo} has little free inventory: run "montar fondear"`);
  });
  console.log("machine stock");
  for (const t of m.tiers) {
    console.log(`  ${t.name}: ${t.cap - t.assigned} of ${t.cap}`);
    if ((t.cap - t.assigned) * 10 < t.cap) avisos.push(`${t.name} is almost out`);
  }
  const { value: sol } = await red.rpc.getBalance(mesa.feeder).send();
  console.log(`feeder ${mesa.feeder}: ${enSol(sol)} SOL`);
  if (sol < 5_000_000n) avisos.push("the feeder is running out of SOL");
  for (const a of avisos) console.log(`ATTENTION ${a}`);
  return avisos.length ? 1 : 0;
}

async function main(): Promise<number> {
  const args = leerArgs(process.argv.slice(2));
  if (args.ayuda) return console.log(AYUDA), SALIDA.bien;
  if (args.estado) return estado().catch((e) => { throw new ErrorConfig(mensaje(e)); });
  const todos = activosJson as Activo[];
  for (const s of args.activos ?? []) if (!todos.some((a) => a.simbolo === s)) throw new ErrorConfig(`unknown symbol: ${s}`);
  const activos = todos.filter((a) => (args.activos ? args.activos.includes(a.simbolo) : a.alimentar));
  const cg = new CoinGecko(configDesdeEnv(process.env));
  const conMesa = !!process.env.ALIMENTADOR_KEYPAIR;
  if (!args.simular && !conMesa) throw new ErrorConfig("set ALIMENTADOR_KEYPAIR, or use --dry-run");
  type Mesa = Awaited<ReturnType<typeof abrirMesa>>;
  const mesas: (Mesa | null)[] = conMesa
    ? await (async () => {
        const red = await conectar();
        const llave = await leerLlave(process.env.ALIMENTADOR_KEYPAIR, "ALIMENTADOR_KEYPAIR");
        const maquinas = args.despliegues ? args.despliegues.map((d) => maquinaDe(d)) : [maquina(red)];
        const r: Mesa[] = [];
        for (const m of maquinas) r.push(await abrirMesa(red, m, llave, activos, args.simular));
        return r;
      })().catch((e) => { throw new ErrorConfig(mensaje(e)); })
    : [null];
  let desfase = 0; // the chain's clock minus this machine's
  const ahora = () => Math.floor(Date.now() / 1000) + desfase;
  // One call per round for every desk: the first desk asks for all ids, the rest are served from memory.
  const precios = conMemoria((ids: string[]) => cg.precios(ids));
  const referencias = conMemoria(async (ids: string[]) => new Map([[ids[0]!, await cg.referencia(ids[0]!, ahora()).catch(() => null)]]));
  const depsDe = (mesa: Mesa | null): Deps => ({
    precios: (ids) => precios(ids),
    referencia: async (rwaId) => (await referencias([rwaId])).get(rwaId) ?? null,
    liquidez: async (mints) => (cg.plan === "keyless" ? new Map() : cg.liquidez(mints)),
    enCadena: async () => {
      if (!mesa) return new Map();
      const { hora, estado } = await mesa.leer();
      desfase = hora - Math.floor(Date.now() / 1000);
      return estado;
    },
    publicar: async (ps) => mesa?.publicar(ps),
    ahora,
  });
  for (;;) {
    precios.olvidar();
    referencias.olvidar();
    let salida: number = SALIDA.bien;
    const observados: number[] = [];
    let fallo = false;
    for (const mesa of mesas) {
      const r = await ciclo(activos, depsDe(mesa));
      const t = ahora();
      observados.push(...r.observados);
      if (r.salida === SALIDA.lectura || r.salida === SALIDA.publicacion) fallo = true;
      salida = Math.max(salida, r.salida);
      console.log(`${new Date(t * 1000).toISOString()} plan=${cg.plan} ${mesa ? mesa.titulo : "no desk"}${args.simular ? " DRY RUN, nothing sent" : ""}`);
      for (const p of r.publicaciones) {
        const ver = (n: bigint) => aDecimal({ mantisa: n, exponente: p.expo });
        console.log(`  ${args.simular ? "would post" : "post"} ${p.simbolo}: price ${p.price} (${ver(p.price)} USD, expo ${p.expo}), observed ${t - p.observedAt}s ago, mirrors ${p.mirrors}`);
        console.log(`    liquidity_usd ${p.liquidityUsd || "0 (not available)"}; jump check ${p.saltoRevisado ? "passed" : "skipped, no last post"}${mesa?.hechos.get(p.simbolo) ?? ""}`);
        if (p.precioReal) console.log(`    LIMITED: the market is at ${ver(p.precioReal)}, above what the program accepts. Posted the highest allowed; if this repeats, the authority must raise the bounds`);
        if (activos.find((a) => a.simbolo === p.simbolo)?.rwaId)
          console.log(p.reference ? `    reference ${ver(p.reference)} (median perpetual index, a proxy): ${primaBps({ mantisa: p.price, exponente: 0 }, { mantisa: p.reference, exponente: 0 })} bps` : "    reference 0 (not available)");
      }
      for (const s of r.sinCambio) console.log(`  unchanged ${s}: CoinGecko has no newer price`);
      for (const x of r.rechazos) console.log(`  REFUSED ${x.simbolo}: ${x.razon}`);
      if (r.error) console.error(`  ERROR ${r.error}`);
    }
    if (args.una) return salida;
    const espera = proximaEspera({ intervalo: args.intervalo, observados, maxAge: EDAD_PRECIO_S, ahora: ahora(), fallo });
    if (espera < args.intervalo) console.log(`  next cycle in ${espera}s${fallo ? " (retry after a failure)" : " (a price would expire before the usual interval)"}`);
    await Bun.sleep(espera * 1000);
  }
}

if (import.meta.main)
  process.exitCode = await main().catch((e) => {
    console.error(mensaje(e));
    return e instanceof ErrorConfig ? SALIDA.config : SALIDA.lectura;
  });
