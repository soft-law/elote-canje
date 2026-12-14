/**
 * Rehearsal on a LOCAL network: the same commands an operator and a player run, against the real programs.
 * Surfpool forks devnet read-only, so the gacha, Metaplex Core, Token Metadata and MagicBlock's VRF program are
 * devnet's own binaries. Nothing is ever sent to devnet.
 *
 * Faked, because a local network cannot do it:
 *   1. elote_canje is loaded by cheatcode (it is not on devnet yet).
 *   2. The oracle's answer: after the real buy and the real VRF request, the pull's status, time and tiers are
 *      written by cheatcode. The tiers are chosen here, not drawn, and the randomness stays at zero.
 *   3. The rent sysvar is copied from devnet (surfpool ships an older, dearer one).
 *   4. SOL comes from the local airdrop.
 *   5. The clock jumps, once, at the end, to make the price stale.
 *
 * Usage: bun scripts/ensayo/ensayo.ts   (needs surfpool and target/deploy/elote_canje.so, or ELOTE_CANJE_SO)
 */
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { fetchEncodedAccount, generateKeyPairSigner, type Address, type KeyPairSigner } from "@solana/kit";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ELOTE_CANJE_PROGRAM_ADDRESS, cobrar, findReciboPda, findVoucher, type Voucher } from "../../client/src/index.ts";
import { findJugador, findTiro, leerJugador, leerMachine, leerTiro } from "../gacha.ts";
import { despliegue, leerFichas, maquina } from "../mesa.ts";
import { MAQUINA } from "../montar/maquina4.ts";
import { pendientes } from "../montar/plan.ts";
import { conectar, enSol, leerLlave, reloj, simular } from "../red.ts";

const RAIZ = new URL("../../", import.meta.url).pathname;
const PUERTO = 18_899;
const URL_LOCAL = `http://127.0.0.1:${PUERTO}`;
const LLAVES = join(RAIZ, "keys/ensayo");
const DEVNET_RPC = "https://api.devnet.solana.com"; // read-only: the fork's source and the rent sysvar
const RENTA = "SysvarRent111111111111111111111111111111111";
const DESPLIEGUE = 3_040_000_000n;

async function rpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  const r: any = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}
/** Cheatcodes only ever go to the loopback address. */
const truco = (metodo: string, ...params: unknown[]) => rpc(URL_LOCAL, `surfnet_${metodo}`, params);
const igual = (que: string, es: unknown, debe: unknown) => {
  if (es !== debe) throw new Error(`FAILED ${que}: ${es}, expected ${debe}`);
  console.log(`  OK ${que}: ${es}`);
};

async function llave(nombre: string, lamports: bigint): Promise<{ ruta: string; s: KeyPairSigner }> {
  const ruta = join(LLAVES, `${nombre}.json`);
  const s = await generateKeyPairSigner(true);
  const [k, p] = await Promise.all([crypto.subtle.exportKey("pkcs8", s.keyPair.privateKey), crypto.subtle.exportKey("raw", s.keyPair.publicKey)]);
  writeFileSync(ruta, JSON.stringify([...new Uint8Array(k).slice(-32), ...new Uint8Array(p)]), { mode: 0o600 });
  if (lamports) await rpc(URL_LOCAL, "requestAirdrop", [s.address, Number(lamports)]);
  return { ruta, s: await leerLlave(ruta, nombre) };
}

const env: Record<string, string> = { ...(process.env as Record<string, string>), RED_LOCAL: "1", SOLANA_RPC_URL: URL_LOCAL };
/** Runs a command of this repo as a user would. `falla`: the text its refusal must contain. */
async function correr(orden: string, falla?: string): Promise<string> {
  console.log(`\n$ ${orden}`);
  const p = Bun.spawn(["bun", ...orden.split(" ")], { cwd: RAIZ, env, stdout: "pipe", stderr: "pipe" });
  const [a, b, salida] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const texto = (a + b).trimEnd();
  console.log(texto.replace(/^/gm, "  "));
  if (falla ? salida === 0 || !texto.includes(falla) : salida !== 0) throw new Error(`FAILED: exit ${salida}${falla ? `, expected a refusal with "${falla}"` : ""}`);
  return texto;
}

const hilo = mkdtempSync(join(tmpdir(), "elote-ensayo-"));
const surfpool = Bun.spawn(["surfpool", "start", "--ci", "--no-deploy", "--network", "devnet", "--port", String(PUERTO), "--ws-port", String(PUERTO + 1)], {
  cwd: hilo, env: { ...process.env, NO_DNA: "1" }, stdout: "ignore", stderr: "ignore",
});

async function ensayo() {
  for (let i = 0; ; i++) {
    if (surfpool.exitCode !== null) throw new Error(`surfpool stopped: is port ${PUERTO} free?`);
    if (await rpc(URL_LOCAL, "getHealth").catch(() => null)) break;
    if (i === 60) throw new Error("surfpool did not start");
    await Bun.sleep(500);
  }
  await truco("getSurfnetInfo"); // only a surfnet answers this
  rmSync(LLAVES, { recursive: true, force: true });
  mkdirSync(LLAVES, { recursive: true });
  rmSync(despliegue({ nombre: "local" }), { force: true });

  console.log("== network");
  const renta = await rpc(DEVNET_RPC, "getAccountInfo", [RENTA, { encoding: "base64" }]);
  await truco("setAccount", RENTA, { data: Buffer.from(renta.value.data[0], "base64").toString("hex") });
  const so = readFileSync(process.env.ELOTE_CANJE_SO ?? join(RAIZ, "target/deploy/elote_canje.so"));
  for (let i = 0; i < so.length; i += 200_000) await truco("writeProgram", ELOTE_CANJE_PROGRAM_ADDRESS, so.subarray(i, i + 200_000).toString("hex"), i);
  console.log(`  elote_canje.so: ${so.length} bytes, sha256 ${new Bun.CryptoHasher("sha256").update(so).digest("hex")}`);
  const autoridad = await llave("autoridad", DESPLIEGUE);
  const alimentador = await llave("alimentador", 0n);
  Object.assign(env, { AUTORIDAD_KEYPAIR: autoridad.ruta, ALIMENTADOR: alimentador.s.address, ALIMENTADOR_KEYPAIR: alimentador.ruta });
  Object.assign(process.env, { RED_LOCAL: "1", SOLANA_RPC_URL: URL_LOCAL });
  const red = await conectar();
  const saldo = async (a: Address) => (await red.rpc.getBalance(a, { commitment: "confirmed" }).send()).value;

  console.log("\n== setup");
  if (!process.env.MONTAJE && pendientes(MAQUINA).length) {
    env.RED_LOCAL = "0"; // a devnet genesis without the local flag: devnet's rules
    await correr("scripts/montar/montar.ts mints", "placeholder image URIs");
    env.RED_LOCAL = "1";
  }
  let montada = "";
  for (const paso of ["mints", "mesa", "fondear"]) {
    // A dry run of `mesa` on a new network stops at its second transaction: the desk of the first was only simulated.
    if (paso !== "mesa") await correr(`scripts/montar/montar.ts ${paso} --dry-run`);
    montada += await correr(`scripts/montar/montar.ts ${paso}`);
  }
  await correr("scripts/montar/montar.ts abrir", "no fresh price");
  await correr("scripts/precios/alimentador.ts --once --dry-run");
  await correr("scripts/precios/alimentador.ts --once"); // live CoinGecko prices
  await correr("scripts/montar/montar.ts abrir --dry-run");
  await correr("scripts/montar/montar.ts abrir");
  for (const paso of ["mints", "mesa", "fondear", "abrir"]) if (!(await correr(`scripts/montar/montar.ts ${paso}`)).includes("already done")) throw new Error(`FAILED: ${paso} is not idempotent`);
  console.log(`\n  setup cost, feeder's SOL included: ${enSol(DESPLIEGUE - (await saldo(autoridad.s.address)))} SOL`);

  const machine = maquina(red, { MONTAJE: process.env.MONTAJE });
  const m = leerMachine((await fetchEncodedAccount(red.rpc, machine) as any).data);
  const { mesa, fichas } = await leerFichas(red, machine, await reloj(red));

  /** Answers the next VRF request of `player` with these tiers. */
  async function oraculo(player: Address, tiers: number[]) {
    const j = await fetchEncodedAccount(red.rpc, await findJugador(machine, player));
    const pull = await findTiro(machine, player, j.exists ? leerJugador(j.data).nextNonce : 0n);
    for (;;) {
      const a = await fetchEncodedAccount(red.rpc, pull, { commitment: "confirmed" });
      if (a.exists && leerTiro(a.data).status === "requested") {
        const d = Buffer.from(a.data);
        d[80] = 2; // fulfilled
        d.writeBigInt64LE(await reloj(red), 131);
        d.set(tiers, 173);
        await truco("setAccount", pull, { data: d.toString("hex") });
        return pull;
      }
      await Bun.sleep(300);
    }
  }
  const jugador = async (nombre: string, lamports: bigint) => {
    const j = await llave(nombre, lamports);
    env.JUGADOR_KEYPAIR = j.ruta;
    return j.s;
  };
  /** Raw token balance, read from the account itself. */
  const tiene = async (owner: Address, mint: Address) => {
    const tokenProgram = fichas.find((f) => f.mint === mint)?.tokenProgram ?? TOKEN_PROGRAM_ADDRESS;
    const a = await fetchEncodedAccount(red.rpc, (await findAssociatedTokenPda({ owner, mint, tokenProgram }))[0], { commitment: "confirmed" });
    return a.exists ? Buffer.from(a.data).readBigUInt64LE(64) : 0n;
  };

  console.log("\n== a player with a pack of 5");
  const ana = await jugador("ana", 100_000_000n);
  await correr("scripts/jugar.ts grifo");
  igual("test USDC from the faucet", await tiene(ana.address, m.usdcMint), 150_000_000n);
  await correr("scripts/jugar.ts grifo", "FaucetCooldown");
  const [pull] = await Promise.all([oraculo(ana.address, [0, 4, 2, 3, 5]), correr("scripts/jugar.ts tirar 5")]);
  igual("after a pack of 5 at 15", await tiene(ana.address, m.usdcMint), 75_000_000n);
  const [bonk, , nvda] = fichas as [typeof fichas[0], typeof fichas[0], typeof fichas[0]];
  const monto = (i: number) => (mesa.tiers[i]!.kind as { amount: bigint }).amount;
  await correr("scripts/jugar.ts redeem 1", "would burn it and pay nothing");
  // Vouchers renumber as they are spent: the list is BONK, NVIDIA, blanco, espadín, extra añejo.
  await correr("scripts/jugar.ts cobrar 1");
  igual("cobrar: raw BONK received = the tier's amount", await tiene(ana.address, bonk.mint), monto(0));
  await correr("scripts/jugar.ts cobrar 1");
  igual("cobrar: raw NVIDIA (Token-2022) received = the tier's amount", await tiene(ana.address, nvda.mint), monto(4));
  await correr("scripts/jugar.ts vender 1");
  igual("vender a 15 USDC bottle at 85%", await tiene(ana.address, m.usdcMint), 75_000_000n + 12_750_000n);
  const vivo = (await leerFichas(red, machine, await reloj(red))).fichas[2]!.activo.price.price;
  await correr("scripts/jugar.ts cambiar 1 NVDAx");
  // 25 USDC x 88% = 22 USD at the posted price (expo -12, 8 decimals), rounded down
  igual("cambiar a 25 USDC bottle at 88%: raw NVIDIA received", (await tiene(ana.address, nvda.mint)) - monto(4), (22n * 10n ** 20n) / vivo);

  console.log("\n== refusals");
  const vale = (index: number): Voucher => ({ owner: ana, machine, pull, index });
  const otra = await simular(red, ana, await cobrar(vale(0), bonk)).then(() => "accepted", (e: Error) => e.message);
  console.log(`  cobrar the same BONK voucher again: ${otra}`);
  const [recibo] = await findReciboPda({ asset: await findVoucher(pull, 0) });
  igual("refused because its receipt exists", otra.includes(recibo) && otra.includes("already in use"), true);

  console.log("\n== one live run of the feeder, after CoinGecko moved");
  for (let i = 0; ; i++) {
    if ((await correr("scripts/precios/alimentador.ts --once")).includes("; posted ")) break;
    if (i === 8) throw new Error("FAILED: CoinGecko's price did not move in 4 minutes");
    await Bun.sleep(30_000);
  }

  console.log("\n== units: what arrived, next to a calculation by hand (plain floats, none of the scripts' math)");
  const uno = await jugador("unidades", 100_000_000n);
  await correr("scripts/jugar.ts grifo");
  await Promise.all([oraculo(uno.address, [0, 1, 4, 2, 2]), correr("scripts/jugar.ts tirar 5")]);
  await Promise.all([oraculo(uno.address, [2]), correr("scripts/jugar.ts tirar 1")]);
  const cg: any = await (await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bonk,dogwifcoin,nvidia-xstock&vs_currencies=usd&precision=full")).json();
  // The displayed amount comes from the token program, with the mint's own decimals and multiplier.
  const mostrado = async (f: (typeof fichas)[0]) => {
    const [ata] = await findAssociatedTokenPda({ owner: uno.address, mint: f.mint, tokenProgram: f.tokenProgram });
    return Number((await rpc(URL_LOCAL, "getTokenAccountBalance", [ata, { commitment: "confirmed" }])).value.uiAmountString);
  };
  const filas: string[] = [];
  const fila = (que: string, usd: number, precio: number, llego: number) => {
    filas.push(`  UNITS ${que}: ${usd} USD / ${precio} = ${usd / precio} by hand; received ${llego}; worth ${(llego * precio).toFixed(4)} USD`);
    if (Math.abs((llego * precio) / usd - 1) > 0.01) throw new Error(`FAILED units\n${filas.join("\n")}`);
  };
  const casos = [["tBONK", "bonk", 5], ["tWIF", "dogwifcoin", 8], ["tNVDA", "nvidia-xstock", 40]] as const;
  const cobrado: number[] = [];
  for (const [i, [simbolo, , valor]] of casos.entries()) {
    await correr("scripts/jugar.ts cobrar 1");
    cobrado.push(await mostrado(fichas[i]!));
    fila(`cobrar ${simbolo}, price at setup`, valor, Number(new RegExp(`${simbolo}: price ([\\d.]+) USD`).exec(montada)![1]), cobrado[i]!);
  }
  for (const [i, [simbolo, id]] of casos.entries()) {
    await correr(`scripts/jugar.ts cambiar 1 ${fichas[i]!.simbolo}`);
    fila(`cambiar a 15 USDC bottle at 88% for ${simbolo}, CoinGecko now`, 13.2, cg[id].usd, Number(((await mostrado(fichas[i]!)) - cobrado[i]!).toPrecision(12)));
  }
  console.log(filas.join("\n"));

  console.log("\n== SOL a new wallet needs, 1 pull, everything on the base layer");
  for (const [nombre, tier, salida] of [["cobrar BONK", 0, "cobrar 1"], ["cobrar NVIDIA", 4, "cobrar 1"], ["vender", 2, "vender 1"], ["cambiar for NVIDIA", 2, "cambiar 1 NVDAx"]] as const) {
    const inicio = 1_000_000_000n;
    const p = await jugador("medir", inicio);
    const gastos: string[] = [];
    const anotar = async (que: string) => gastos.push(`${que} ${enSol(inicio - (await saldo(p.address)))}`);
    await correr("scripts/jugar.ts grifo");
    await anotar("grifo");
    await Promise.all([oraculo(p.address, [tier]), correr("scripts/jugar.ts tirar 1")]);
    await anotar("buy+spin+claim");
    await correr(`scripts/jugar.ts ${salida}`);
    await anotar("exit");
    console.log(`  SPENT SO FAR, ${nombre}: ${gastos.join(", ")}`);
  }
  for (const lamports of (process.env.PROBAR_SALDOS ?? "").split(",").filter(Boolean).map(BigInt)) {
    const p = await jugador("justo", lamports);
    const paso = async (o: string) => correr(`scripts/jugar.ts ${o}`);
    const fin = await (async () => {
      await paso("grifo");
      await Promise.race([Promise.all([oraculo(p.address, [2]), paso("tirar 1")]), Bun.sleep(60_000).then(() => { throw new Error("no draw"); })]);
      await paso("cambiar 1 NVDAx");
    })().then(() => "enough", () => "NOT enough");
    console.log(`  START ${enSol(lamports)} SOL: ${fin}`);
  }


  console.log("\n== a leaked feeder key");
  const nueva = await llave("alimentador2", 0n);
  env.ALIMENTADOR = nueva.s.address;
  env.JUGADOR_KEYPAIR = join(LLAVES, "ana.json");
  await correr("scripts/montar/montar.ts emergencia");
  await correr("scripts/precios/alimentador.ts --once", "the desk's feeder is"); // the old key
  await correr("scripts/jugar.ts cambiar 1 BONK", "no price");
  await correr("scripts/montar/montar.ts reanudar", "post prices first");
  const pausada = await jugador("pausada", 100_000_000n);
  await correr("scripts/jugar.ts grifo");
  await Promise.all([oraculo(pausada.address, [2]), correr("scripts/jugar.ts tirar 1")]);
  await correr("scripts/jugar.ts vender 1");
  igual("vender works while cambiar is paused", await tiene(pausada.address, m.usdcMint), 147_750_000n);
  env.ALIMENTADOR_KEYPAIR = nueva.ruta;
  await correr("scripts/montar/montar.ts fondear");
  for (let i = 0; i < 8 && !(await correr("scripts/montar/montar.ts reanudar --dry-run").catch(() => "")); i++) {
    await Bun.sleep(i ? 30_000 : 0); // the program only takes observations newer than the last one
    await correr("scripts/precios/alimentador.ts --once").catch(() => "");
  }
  env.JUGADOR_KEYPAIR = join(LLAVES, "ana.json");
  await correr("scripts/jugar.ts cambiar 1 BONK", "Paused"); // prices are back, the pause is not lifted yet
  await correr("scripts/montar/montar.ts reanudar");
  await correr("scripts/precios/alimentador.ts --estado");

  console.log("\n== a stale price (the clock jumps 61 minutes)");
  env.JUGADOR_KEYPAIR = join(LLAVES, "ana.json");
  const antes = await reloj(red);
  await truco("timeTravel", { absoluteTimestamp: Number(antes + 3_660n) * 1_000 });
  console.log(`  chain clock ${antes} -> ${await reloj(red)}`);
  await correr("scripts/jugar.ts cambiar 1 BONK", "StalePrice");
  await correr("scripts/jugar.ts vender 1"); // selling uses no price
  igual("vender a 75 USDC bottle at 85%", await tiene(ana.address, m.usdcMint), 87_750_000n + 63_750_000n);
  await correr("scripts/jugar.ts estado");
  console.log("\nREHEARSAL PASSED");
}

try {
  await ensayo();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  surfpool.kill();
  await surfpool.exited;
  rmSync(hilo, { recursive: true, force: true });
}
process.exit(); // a measured player that ran out of SOL leaves its timer behind
