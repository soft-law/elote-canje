/** Play the main machine (or MONTAJE / MAQUINA) from the terminal, on the base layer. Run with --help for usage. */
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { address, fetchEncodedAccount, fetchEncodedAccounts, generateKeyPairSigner, getAddressDecoder, getBase58Decoder, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  ELOTE_CANJE_PROGRAM_ADDRESS, Exit, GACHA_PROGRAM, RECIBO_DISCRIMINATOR, acreditar, cambiar, cobrar, comprarBoost, cotizar, decodePuntos, decodePuntosMesa,
  decodeRecibo, findAcreditadoPda, findMesaPda, findPuntosMesaPda, findPuntosPda, findVoucher, grifo, puntosDe, tirarConPuntos, vender, type Voucher,
} from "../client/src/index.ts";
import { CORE, RESPIN_SECS, buyPull, claim, findJugador, findTiro, leerJugador, leerMachine, leerTiro, spin, type Machine } from "./gacha.ts";
import { leerFichas, maquina, type Ficha } from "./mesa.ts";
import { aDecimal } from "./precios/precio.ts";
import { conectar, enSol, enlace, enviar, leerLlave, reloj, simular, type Red } from "./red.ts";

const AYUDA = `bun scripts/jugar.ts <command>
  cartera               creates a throwaway devnet wallet in keys/jugador.json and prints its address
  estado                balances, posted prices and your vouchers, numbered
  grifo                 150 test USDC (once every 8 hours)
  tirar [1|3|5]         buys a pack (default 1), asks for the draw, waits for it and claims the vouchers.
                        Run it again if it stops halfway: it continues the same pack
  cobrar <n>            token voucher n for its tokens
                        (never use the gacha's own "redeem" on a token voucher: it burns it and pays nothing)
  vender <n>            product voucher n for test USDC
  cambiar <n> <token>   product voucher n for any of the desk's exchange tokens (test ones: BONK, WIF, NVDAx,
                        XAUt0 for gold, SPYx for the S&P 500, TSLAx... estado lists them) at the posted price
  puntos                your points, the boost, and your swaps not credited yet
  acreditar             credits the points of every swap not credited yet (vender: 1 per USDC of value,
                        cambiar: 0.8). Refused at no cost while the desk's backing is short: try again later
  boost                 "double points on the next swap you credit", for 10 points
  tirar-con-puntos [1|3|5]  a pack paid with points (300 a pull), then the draw and the claims, as tirar
  --dry-run             with any command that sends: simulates it and prints its cost; sends nothing
env: JUGADOR_KEYPAIR (default keys/jugador.json), MAQUINA (default despliegues/devnet.json), SOLANA_RPC_URL, RED_LOCAL`;

const SIMULA = process.argv.includes("--dry-run");
const RUTA = process.env.JUGADOR_KEYPAIR || new URL("../keys/jugador.json", import.meta.url).pathname;
const n6 = (x: bigint, decimales: number) => aDecimal({ mantisa: x, exponente: -decimales });

type Vale = Voucher & { asset: Address; tier: number; nombre: string; detalle: string; producto?: bigint };
type Mesa = Awaited<ReturnType<typeof leerFichas>>;
type Ctx = { red: Red; yo: KeyPairSigner; machine: Address; m: Machine; mesa: Mesa["mesa"]; fichas: Ficha[]; hora: bigint };

async function cartera() {
  if (!existsSync(RUTA)) {
    mkdirSync(dirname(RUTA), { recursive: true });
    const s = await generateKeyPairSigner(true);
    const [privada, publica] = await Promise.all([crypto.subtle.exportKey("pkcs8", s.keyPair.privateKey), crypto.subtle.exportKey("raw", s.keyPair.publicKey)]);
    writeFileSync(RUTA, JSON.stringify([...new Uint8Array(privada).slice(-32), ...new Uint8Array(publica)]), { mode: 0o600, flag: "wx" });
  }
  console.log(`wallet ${(await leerLlave(RUTA, "JUGADOR_KEYPAIR")).address}\nget devnet SOL for it at https://faucet.solana.com`);
}

async function contexto(): Promise<Ctx> {
  const red = await conectar();
  const machine = maquina(red);
  if (!existsSync(RUTA)) throw new Error('no wallet yet: run "cartera" first');
  const yo = await leerLlave(RUTA, "JUGADOR_KEYPAIR");
  const hora = await reloj(red);
  const [cuenta, d] = await Promise.all([fetchEncodedAccount(red.rpc, machine), leerFichas(red, machine, hora)]);
  if (!cuenta.exists) throw new Error(`there is no machine at ${machine}`);
  return { red, yo, machine, m: leerMachine(cuenta.data), hora, ...d };
}

const ataDe = async (owner: Address, mint: Address, tokenProgram: Address) => (await findAssociatedTokenPda({ owner, mint, tokenProgram }))[0];

async function saldos({ red, yo, m, fichas }: Ctx) {
  const usdc = await ataDe(yo.address, m.usdcMint, TOKEN_PROGRAM_ADDRESS);
  const cuentas = await fetchEncodedAccounts(red.rpc, [usdc, ...(await Promise.all(fichas.map((f) => ataDe(yo.address, f.mint, f.tokenProgram))))], { commitment: "confirmed" });
  const crudo = cuentas.map((c) => (c.exists ? Buffer.from(c.data as Uint8Array).readBigUInt64LE(64) : 0n));
  const { value: sol } = await red.rpc.getBalance(yo.address, { commitment: "confirmed" }).send();
  return { usdc: crudo[0]!, texto: [`${enSol(sol)} SOL`, `${n6(crudo[0]!, 6)} test USDC`, ...fichas.map((f, i) => `${n6(crudo[i + 1]!, f.activo.decimals)} test ${f.simbolo}`)].join(" | ") };
}

/** Sends, then prints the signature and the new balances. */
async function hacer(c: Ctx, titulo: string, ixs: Instruction[]) {
  if (SIMULA) {
    const s = await simular(c.red, c.yo, ixs);
    console.log(`${titulo} (DRY RUN, nothing is sent)\n  network ${c.red.nombre}, payer ${c.yo.address}\n  simulated: ${enSol(s.costo)} SOL, ${s.cu} CU, ${s.bytes} bytes`);
    return;
  }
  const firma = await enviar(c.red, c.yo, ixs);
  console.log(`${titulo}\n  ${enlace(c.red, firma)}\n  balance: ${(await saldos(c)).texto}`);
}

/** The player's record and pulls, oldest first. One delegated to the rollup is not in `lista`. */
async function tiros({ red, yo, machine }: Ctx) {
  const j = await fetchEncodedAccount(red.rpc, await findJugador(machine, yo.address), { commitment: "confirmed" });
  const jugador = j.exists ? leerJugador(j.data) : { nextNonce: 0n, vivo: false };
  const pulls = await Promise.all(Array.from({ length: Number(jugador.nextNonce) }, (_, i) => findTiro(machine, yo.address, BigInt(i))));
  const lista = [];
  for (let i = 0; i < pulls.length; i += 100)
    for (const t of await fetchEncodedAccounts(red.rpc, pulls.slice(i, i + 100), { commitment: "confirmed" })) if (t.exists && t.programAddress === GACHA_PROGRAM) lista.push({ pull: t.address, ...leerTiro(t.data) });
  return { ...jugador, ultimo: pulls.at(-1), lista };
}

/** Claimed vouchers this wallet won and still holds. */
async function vales(c: Ctx): Promise<Vale[]> {
  const todos: Vale[] = [];
  for (const t of (await tiros(c)).lista)
    for (let index = 0; index < t.claimed; index++) {
      const tier = t.tiers[index]!;
      const kind = c.mesa.tiers[tier]!.kind;
      const f = kind.__kind === "Fungible" ? c.fichas.find((x) => x.mint === kind.mint)! : null;
      const producto = kind.__kind === "Physical" ? kind.value : undefined;
      const detalle = f && kind.__kind === "Fungible" ? `${n6(kind.amount, f.activo.decimals)} test ${f.simbolo} (cobrar)` : `worth ${n6(producto ?? 0n, 6)} (vender, cambiar)`;
      todos.push({ owner: c.yo, machine: c.machine, pull: t.pull, index, asset: await findVoucher(t.pull, index), tier, nombre: c.m.tiers[tier]!.name, detalle, producto });
    }
  const vivos: Vale[] = [];
  for (let i = 0; i < todos.length; i += 100) {
    const cuentas = await fetchEncodedAccounts(c.red.rpc, todos.slice(i, i + 100).map((v) => v.asset), { commitment: "confirmed" });
    // A Core asset: key 1, then its owner. A burned one is left with a single byte.
    cuentas.forEach((a, k) => a.exists && a.programAddress === CORE && a.data.length > 33 && getAddressDecoder().decode(a.data, 1) === c.yo.address && vivos.push(todos[i + k]!));
  }
  return vivos;
}

async function estado(c: Ctx) {
  console.log(`machine ${c.machine} on ${c.red.nombre}\nwallet  ${c.yo.address}\nbalance ${(await saldos(c)).texto}\n\nposted prices (Price data by CoinGecko, https://www.coingecko.com)`);
  for (const f of c.fichas) {
    const { price, expo, limits } = f.activo;
    const edad = c.hora - price.observedAt;
    console.log(`  ${f.simbolo} ${price.price ? `${aDecimal({ mantisa: price.price, exponente: expo })} USD, ${edad}s old${edad > limits.maxAgeSecs ? ": too old for cambiar" : ""}` : "no price yet"}`);
  }
  const v = await vales(c);
  console.log(`\nyour vouchers${v.length ? "" : ": none"}`);
  v.forEach((x, i) => console.log(`  ${i + 1}. ${x.nombre}: ${x.detalle}`));
}

async function tirar(c: Ctx, count: number, conPuntos = false) {
  const { red, yo, machine, m } = c;
  if (![1, 3, 5].includes(count)) throw new Error("a pack is 1, 3 or 5");
  const leer = async (pull: Address) => {
    const a = await fetchEncodedAccount(red.rpc, pull, { commitment: "confirmed" });
    if (!a.exists) throw new Error(`the pull ${pull} does not exist`);
    if (a.programAddress !== GACHA_PROGRAM) throw new Error(`the pull ${pull} is in MagicBlock's rollup: finish it where you started it`);
    return leerTiro(a.data);
  };
  const antes = await tiros(c);
  let pull = antes.vivo ? antes.ultimo! : null;
  if (!pull) {
    pull = await findTiro(machine, yo.address, antes.nextNonce);
    if (conPuntos) {
      const { pm, mios } = await misPuntos(c);
      if (!pm) throw new Error("this desk has no points yet");
      const costo = pm.config.puntosPorTiro * BigInt(count);
      if ((mios?.saldo ?? 0n) < costo) throw new Error(`a pack of ${count} costs ${costo} points; you have ${mios?.saldo ?? 0n}`);
      const compra = await tirarConPuntos(yo, machine, m, antes.nextNonce, count);
      await hacer(c, `bought ${count} with ${costo} points and asked for the draw: pull ${pull}`, [...compra, await spin(yo, pull)]);
    } else {
      const precio = m.priceUsdc * BigInt(count);
      if ((await saldos(c)).usdc < precio) throw new Error(`a pack of ${count} costs ${n6(precio, 6)} test USDC: run "grifo" first`);
      const cuentas = { jugador: await ataDe(yo.address, m.usdcMint, TOKEN_PROGRAM_ADDRESS), vendedor: await ataDe(m.seller, m.usdcMint, TOKEN_PROGRAM_ADDRESS) };
      await hacer(c, `bought ${count} and asked for the draw: pull ${pull}`, [await buyPull(yo, machine, m, antes.nextNonce, count, cuentas), await spin(yo, pull)]);
    }
    if (SIMULA) return;
  } else {
    if (SIMULA) throw new Error("you have a pull in progress: run the command without --dry-run to finish it");
    const t = await leer(pull);
    console.log(`continuing pull ${pull} (${t.status})`);
    if (t.status === "paid") await hacer(c, "asked for the draw", [await spin(yo, pull)]);
    else if (t.status === "requested" && (await reloj(red)) - t.requestedAt >= RESPIN_SECS) await hacer(c, "asked for the draw again", [await spin(yo, pull, true)]);
  }
  let t = await leer(pull);
  for (let i = 0; t.status === "requested"; i++) {
    if (i === 0) console.log("waiting for MagicBlock's VRF oracle...");
    if (i === 90) throw new Error("the oracle has not answered. Run the same command again in a minute: it asks again");
    await Bun.sleep(1_500);
    t = await leer(pull).catch(() => t);
  }
  for (let i = t.claimed; i < t.count; i++) await hacer(c, `claimed ${i + 1} of ${t.count}: ${m.tiers[t.tiers[i]!]!.name}`, [await claim(yo, machine, pull, i)]);
  await estado({ ...c, hora: await reloj(red) });
}

async function elegir(c: Ctx, n: string | undefined, producto: boolean): Promise<Vale> {
  const v = (await vales(c))[Number(n) - 1];
  if (!v) throw new Error(`no voucher ${n ?? ""}: see the numbers with "estado"`);
  if ((v.producto !== undefined) !== producto) throw new Error(`${v.nombre} is a ${producto ? "token voucher: use cobrar" : "product voucher: use vender or cambiar"}`);
  return v;
}

async function salir(c: Ctx, orden: string, n?: string, token?: string) {
  const v = await elegir(c, n, orden !== "cobrar");
  const usdc = { mint: c.m.usdcMint, tokenProgram: TOKEN_PROGRAM_ADDRESS };
  if (orden === "cobrar") {
    const kind = c.mesa.tiers[v.tier]!.kind;
    return hacer(c, `cobrar ${v.nombre}: ${v.detalle}`, await cobrar(v, c.fichas.find((f) => kind.__kind === "Fungible" && f.mint === kind.mint)!));
  }
  if (orden === "vender") {
    const pago = (v.producto! * BigInt(c.mesa.terms.venderBps)) / 10_000n;
    return hacer(c, `vender ${v.nombre}: ${n6(pago, 6)} test USDC`, await vender(v, usdc, pago));
  }
  const f = c.fichas.find((x) => x.simbolo.toLowerCase() === token?.toLowerCase());
  if (!f) throw new Error(`choose a token: ${c.fichas.map((x) => x.simbolo).join(", ")}`);
  const sale = cotizar(v.producto!, c.mesa.terms.cambiarBps, f.activo);
  // 1% of room, in case the feeder posts between this quote and the transaction.
  return hacer(c, `cambiar ${v.nombre}: about ${n6(sale, f.activo.decimals)} test ${f.simbolo}`, await cambiar(v, f, usdc.mint, (sale * 99n) / 100n));
}

// ---------- points ----------

/** The desk's points, hers, and her receipts of this desk, each with whether it was credited. */
async function misPuntos(c: Ctx) {
  const { red, yo, machine } = c;
  const [mesa] = await findMesaPda({ machine });
  const [[pmDir], [mioDir]] = await Promise.all([findPuntosMesaPda({ mesa }), findPuntosPda({ mesa, player: yo.address })]);
  const [pmC, mioC] = await fetchEncodedAccounts(red.rpc, [pmDir, mioDir], { commitment: "confirmed" });
  const pm = pmC!.exists ? decodePuntosMesa(pmC!).data : null;
  const mios = mioC!.exists ? decodePuntos(mioC!).data : null;
  const b58 = getBase58Decoder();
  // Her receipts: owner at byte 72, desk at byte 8.
  const crudos = await red.rpc
    .getProgramAccounts(ELOTE_CANJE_PROGRAM_ADDRESS, {
      encoding: "base64", commitment: "confirmed",
      filters: [
        { memcmp: { offset: 0n, bytes: b58.decode(RECIBO_DISCRIMINATOR) as never, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: mesa as never, encoding: "base58" } },
        { memcmp: { offset: 72n, bytes: yo.address as never, encoding: "base58" } },
      ],
    })
    .send();
  const recibos = crudos.map((r) => ({ address: r.pubkey, ...decodeRecibo({ address: r.pubkey, data: Buffer.from(r.account.data[0], "base64") } as never).data }));
  const marcas = await Promise.all(recibos.map(async (r) => (await findAcreditadoPda({ recibo: r.address }))[0]));
  const hechas = marcas.length ? await fetchEncodedAccounts(red.rpc, marcas, { commitment: "confirmed" }) : [];
  const lista = recibos.map((r, i) => {
    const kind = c.mesa.tiers[r.tier]?.kind;
    const value = kind?.__kind === "Physical" ? kind.value : 0n;
    const salida = r.exit === Exit.Vender ? "vender" : r.exit === Exit.Cambiar ? "cambiar" : "cobrar";
    const gana = !pm || !value || r.exit === Exit.Cobrar || r.settledAt < pm.desde ? 0n
      : puntosDe(value, r.exit === Exit.Vender ? c.mesa.terms.venderBps : c.mesa.terms.cambiarBps, r.exit === Exit.Vender ? pm.config.venderBps : pm.config.cambiarBps, pm.usdcPorPunto, mios?.boost === 1);
    return { ...r, nombre: c.m.tiers[r.tier]?.name ?? `tier ${r.tier}`, salida, acreditado: hechas[i]!.exists, gana };
  });
  return { pm, mios, lista };
}

async function puntos(c: Ctx) {
  const { pm, mios, lista } = await misPuntos(c);
  if (!pm) return console.log("this desk has no points yet");
  console.log(`points of desk ${pm.mesa}${pm.config.activo ? "" : " (switched off)"}
  a pull ${pm.config.puntosPorTiro} points, the boost ${pm.config.costoBoost}; vender earns ${pm.config.venderBps} bps of the value, cambiar ${pm.config.cambiarBps}
  backing ${n6(pm.respaldo, 6)} of ${n6(pm.config.topeRespaldo, 6)} test USDC; swaps from ${new Date(Number(pm.desde) * 1000).toISOString()}
you have ${mios?.saldo ?? 0n} points (earned ${mios?.ganados ?? 0n}, spent ${mios?.gastados ?? 0n})${mios?.boost ? "; double points on the next swap you credit" : ""}`);
  const pendientes = lista.filter((r) => !r.acreditado && r.gana > 0n);
  console.log(`swaps not credited yet${pendientes.length ? "" : ": none"}`);
  pendientes.forEach((r) => console.log(`  ${r.nombre}, ${r.salida}: ${r.gana} points`));
}

async function acreditarTodo(c: Ctx) {
  const { pm, lista } = await misPuntos(c);
  if (!pm) throw new Error("this desk has no points yet");
  const pendientes = lista.filter((r) => !r.acreditado && r.gana > 0n);
  if (!pendientes.length) return console.log("nothing to credit");
  for (const r of pendientes) await hacer(c, `acreditar ${r.nombre} (${r.salida}): ${r.gana} points`, [await acreditar(c.yo, c.machine, r.asset, c.yo.address, c.m.usdcMint)]);
  if (!SIMULA) await puntos(c);
}

async function boost(c: Ctx) {
  const { pm, mios } = await misPuntos(c);
  if (!pm) throw new Error("this desk has no points yet");
  if (mios?.boost) throw new Error("you already have a boost waiting for your next swap");
  await hacer(c, `boost for ${pm.config.costoBoost} points: double points on the next swap you credit`, [await comprarBoost(c.yo, c.machine, c.m.usdcMint)]);
}

const [orden, a, b] = process.argv.slice(2).filter((x) => x !== "--dry-run");
async function main() {
  if (orden === "cartera") return cartera();
  if (orden === "redeem") {
    const v = (await vales(await contexto()))[Number(a) - 1];
    if (!v) throw new Error(`no voucher ${a ?? ""}: see the numbers with "estado"`);
    if (v.producto === undefined) throw new Error(`${v.nombre} is a token voucher: the gacha's redeem would burn it and pay nothing. Use cobrar`);
    throw new Error(`no bottle is shipped on devnet, so this script does not redeem ${v.nombre}. Use vender or cambiar`);
  }
  if (!["estado", "grifo", "tirar", "cobrar", "vender", "cambiar", "puntos", "acreditar", "boost", "tirar-con-puntos"].includes(orden ?? "")) return console.log(AYUDA);
  const c = await contexto();
  if (orden === "estado") return estado(c);
  if (orden === "grifo") return hacer(c, "grifo: 150 test USDC", await grifo(c.yo, address(c.m.usdcMint)));
  if (orden === "tirar") return tirar(c, Number(a ?? 1));
  if (orden === "tirar-con-puntos") return tirar(c, Number(a ?? 1), true);
  if (orden === "puntos") return puntos(c);
  if (orden === "acreditar") return acreditarTodo(c);
  if (orden === "boost") return boost(c);
  return salir(c, orden!, a, b);
}
await main().catch((e) => {
  console.error(`refused: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
