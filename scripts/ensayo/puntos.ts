/**
 * Rehearsal of the points upgrade on a LOCAL network that forks devnet read-only, against machine #4 as it is on
 * devnet now: its desk, receipts, vaults and the deployed elote_canje. Nothing is ever sent to devnet.
 *
 *   1. The upgrade itself, with the real upgrade authority's forked balance and no airdrop to it: `program extend`,
 *      `program write-buffer`, `program upgrade`, as the coordinator will run them. Its SOL is measured.
 *   2. `montar puntos`: init_puntos with the approved numbers and the authority's test USDC as backing.
 *   3. A player: faucet, a pack of 5, `vender` each prize, `acreditar`, the boost, a pack of 1 paid with points
 *      (`tirar_con_puntos` calling the gacha's `buy_pull`), its draw and claim, and the boosted credit.
 *   4. After each step: USDC reserved = what the unsettled vouchers are owed + the points' backing (by deltas).
 *   5. The other old exits on the new binary, sent by the DEPLOYED client (`git archive d307d27`, its own
 *      scripts/jugar.ts and generated instructions): `cobrar` of a tNVDA voucher (Token-2022, scaled UI amount),
 *      `cambiar` of a product into tNVDA and into tBONK (classic SPL). After each: USDC reserved = owed + backing,
 *      the token's own reserve moved by exactly the voucher (cobrar) or not at all (cambiar), and every vault covers
 *      its reserve. Then the new client credits the two `cambiar` receipts.
 *
 * Faked, because a local network cannot do it: the oracle's answer (the pull's status, time and tiers are written
 * by cheatcode, the tiers chosen here), the rent sysvar copied from devnet, and the player's SOL (airdrop).
 *
 * Usage: AUTORIDAD_KEYPAIR=<the machine's authority and the program's upgrade authority> bun scripts/ensayo/puntos.ts
 *        (needs surfpool, the Solana CLI and the v3 build in target/deploy/elote_canje.so, or ELOTE_CANJE_SO)
 */
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { fetchEncodedAccount, generateKeyPairSigner, getAddressDecoder, type Address } from "@solana/kit";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ELOTE_CANJE_PROGRAM_ADDRESS, decodeActivo, decodeMesa, decodePuntos, decodePuntosMesa, findActivoPda, findMesaPda, findPuntosMesaPda, findPuntosPda,
} from "../../client/src/index.ts";
import { findJugador, findTiro, leerJugador, leerMachine, leerTiro } from "../gacha.ts";
import { conectar, enSol, leerLlave } from "../red.ts";

const RAIZ = new URL("../../", import.meta.url).pathname;
const PUERTO = 18_909;
const URL_LOCAL = `http://127.0.0.1:${PUERTO}`;
const WS_LOCAL = `ws://127.0.0.1:${PUERTO + 1}`;
const LLAVES = join(RAIZ, "keys/ensayo-puntos");
const DEVNET_RPC = "https://api.devnet.solana.com"; // read-only: the fork's source and the rent sysvar
const RENTA = "SysvarRent111111111111111111111111111111111";
const MAQUINA4 = "HXFs9zrFNWfMDz8B2TNZoKSMas4pwkdenMKTKfQ7hAdf" as Address;
const PROGRAMA = ELOTE_CANJE_PROGRAM_ADDRESS;
// Machine #4's tiers: 0 BONK, 1 WIF, 2 blanco (15), 3 espadín (25), 4 NVIDIA, 5 extra añejo (75).
const BONK = 0, BLANCO = 2, ESPADIN = 3, NVIDIA = 4, ANEJO = 5;
const DESPLEGADO = "d307d27"; // the source of the deployed program and of the client the web runs today

async function rpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  const r: any = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}
const truco = (metodo: string, ...params: unknown[]) => rpc(URL_LOCAL, `surfnet_${metodo}`, params);
const igual = (que: string, es: unknown, debe: unknown) => {
  if (es !== debe) throw new Error(`FAILED ${que}: ${es}, expected ${debe}`);
  console.log(`  OK ${que}: ${es}`);
};

const autoridadRuta = process.env.AUTORIDAD_KEYPAIR;
if (!autoridadRuta) throw new Error("set AUTORIDAD_KEYPAIR to the machine's authority (also the program's upgrade authority)");
const env: Record<string, string> = { ...(process.env as Record<string, string>), RED_LOCAL: "1", SOLANA_RPC_URL: URL_LOCAL, MAQUINA: MAQUINA4, MONTAJE: "" };

async function correr(orden: string[], falla?: string, cwd = RAIZ): Promise<string> {
  console.log(`\n$ ${cwd === RAIZ ? "" : `(in ${cwd}) `}${orden.join(" ")}`);
  const p = Bun.spawn(orden, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [a, b, salida] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const texto = (a + b).trimEnd();
  console.log(texto.replace(/^/gm, "  "));
  if (falla ? salida === 0 || !texto.includes(falla) : salida !== 0) throw new Error(`FAILED: exit ${salida}${falla ? `, expected "${falla}"` : ""}`);
  return texto;
}
const bun = (orden: string, falla?: string) => correr(["bun", ...orden.split(" ")], falla);
/** The Solana CLI, always at the loopback address: never the CLI's configured cluster. */
const cli = (...args: string[]) => correr(["solana", ...args, "--url", URL_LOCAL, "--ws", WS_LOCAL, "--keypair", autoridadRuta!, "--commitment", "confirmed"]);

const hilo = mkdtempSync(join(tmpdir(), "elote-puntos-"));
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
  const renta = await rpc(DEVNET_RPC, "getAccountInfo", [RENTA, { encoding: "base64" }]);
  await truco("setAccount", RENTA, { data: Buffer.from(renta.value.data[0], "base64").toString("hex") });
  Object.assign(process.env, { RED_LOCAL: "1", SOLANA_RPC_URL: URL_LOCAL });
  const red = await conectar();
  if (red.nombre !== "local") throw new Error("not local");
  const autoridad = await leerLlave(autoridadRuta, "AUTORIDAD_KEYPAIR");
  const saldo = async (a: Address) => BigInt((await rpc(URL_LOCAL, "getBalance", [a, { commitment: "confirmed" }])).value);

  console.log("== 1. the upgrade, with the authority's forked devnet balance");
  const so = readFileSync(process.env.ELOTE_CANJE_SO ?? join(RAIZ, "target/deploy/elote_canje.so"));
  console.log(`  new elote_canje.so: ${so.length} bytes, sha256 ${new Bun.CryptoHasher("sha256").update(so).digest("hex")}, e_flags ${so.readUInt32LE(0x30)}`);
  const programa = await rpc(URL_LOCAL, "getAccountInfo", [PROGRAMA, { encoding: "base64" }]);
  const datos = getAddressDecoder().decode(Buffer.from(programa.value.data[0], "base64"), 4);
  const antes = await rpc(URL_LOCAL, "getAccountInfo", [datos, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
  const espacio = Buffer.from((await rpc(URL_LOCAL, "getAccountInfo", [datos, { encoding: "base64" }])).value.data[0], "base64").length;
  const actual = espacio - 45;
  console.log(`  program data ${datos}: ${espacio} bytes (${actual} of program), ${enSol(BigInt(antes.value.lamports))} SOL`);
  const inicial = await saldo(autoridad.address);
  console.log(`  authority ${autoridad.address}: ${enSol(inicial)} SOL (forked from devnet)`);
  const extra = so.length - actual;
  const pasos: string[] = [];
  const anotar = async (que: string, desde: bigint) => {
    const ahora = await saldo(autoridad.address);
    pasos.push(`${que}: ${enSol(desde - ahora)} SOL`);
    return ahora;
  };
  let s = inicial;
  if (extra > 0) {
    await cli("program", "extend", PROGRAMA, String(extra));
    s = await anotar(`extend by ${extra} bytes (kept for good)`, s);
  }
  const buffer = await generateKeyPairSigner(true);
  const [k, p] = await Promise.all([crypto.subtle.exportKey("pkcs8", buffer.keyPair.privateKey), crypto.subtle.exportKey("raw", buffer.keyPair.publicKey)]);
  const rutaBuffer = join(LLAVES, "buffer.json");
  writeFileSync(rutaBuffer, JSON.stringify([...new Uint8Array(k).slice(-32), ...new Uint8Array(p)]), { mode: 0o600 });
  await cli("program", "write-buffer", process.env.ELOTE_CANJE_SO ?? join(RAIZ, "target/deploy/elote_canje.so"), "--buffer", rutaBuffer, "--use-rpc");
  const pico = await anotar("write-buffer (refunded at the upgrade)", s);
  await cli("program", "upgrade", buffer.address, PROGRAMA, "--upgrade-authority", autoridadRuta!);
  const fin = await saldo(autoridad.address);
  pasos.push(`upgrade (the buffer's rent comes back): ${enSol(pico - fin)} SOL`);
  console.log(`  ${pasos.join("\n  ")}\n  UPGRADE COST: peak ${enSol(inicial - pico)} SOL, net ${enSol(inicial - fin)} SOL; authority left with ${enSol(fin)} SOL`);
  await cli("program", "show", PROGRAMA);
  const desplegado = Buffer.from((await rpc(URL_LOCAL, "getAccountInfo", [datos, { encoding: "base64" }])).value.data[0], "base64");
  igual("the program data now holds the new binary byte for byte", Buffer.compare(desplegado.subarray(45, 45 + so.length), so), 0);

  console.log("\n== 2. points at machine #4's desk");
  const [mesa] = await findMesaPda({ machine: MAQUINA4 });
  const m = leerMachine((await fetchEncodedAccount(red.rpc, MAQUINA4) as any).data);
  const [usdcActivo] = await findActivoPda({ mesa, mint: m.usdcMint });
  const [puntosMesa] = await findPuntosMesaPda({ mesa });
  const reservado = async () => decodeActivo(await fetchEncodedAccount(red.rpc, usdcActivo, { commitment: "confirmed" }) as any).data.reserved;
  const respaldo = async () => {
    const a = await fetchEncodedAccount(red.rpc, puntosMesa, { commitment: "confirmed" });
    return a.exists ? decodePuntosMesa(a).data.respaldo : 0n;
  };
  Object.assign(env, { AUTORIDAD_KEYPAIR: autoridadRuta });
  const r0 = await reservado();
  await bun("scripts/montar/montar.ts puntos --dry-run");
  await bun("scripts/montar/montar.ts puntos");
  if (!(await bun("scripts/montar/montar.ts puntos")).includes("already done")) throw new Error("FAILED: montar puntos is not idempotent");
  igual("init and funding reserve nothing yet", await reservado(), r0);

  /** Each sale releases its voucher's 85%; each point held keeps 0.05. */
  let liberado = 0n;
  const invariante = async (que: string) => igual(`USDC reserved = owed + backing, ${que}`, await reservado(), r0 - liberado + (await respaldo()));

  console.log("\n== 3. a player");
  const ana = await (async () => {
    const s = await generateKeyPairSigner(true);
    const [k, p] = await Promise.all([crypto.subtle.exportKey("pkcs8", s.keyPair.privateKey), crypto.subtle.exportKey("raw", s.keyPair.publicKey)]);
    const ruta = join(LLAVES, "ana.json");
    writeFileSync(ruta, JSON.stringify([...new Uint8Array(k).slice(-32), ...new Uint8Array(p)]), { mode: 0o600 });
    await rpc(URL_LOCAL, "requestAirdrop", [s.address, 200_000_000]);
    env.JUGADOR_KEYPAIR = ruta;
    return s;
  })();
  const tiene = async (owner: Address) => {
    const a = await fetchEncodedAccount(red.rpc, (await findAssociatedTokenPda({ owner, mint: m.usdcMint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0], { commitment: "confirmed" });
    return a.exists ? Buffer.from(a.data).readBigUInt64LE(64) : 0n;
  };
  const [suyos] = await findPuntosPda({ mesa, player: ana.address });
  const puntos = async () => {
    const a = await fetchEncodedAccount(red.rpc, suyos, { commitment: "confirmed" });
    return a.exists ? decodePuntos(a).data : null;
  };
  async function oraculo(player: Address, tiers: number[]) {
    const j = await fetchEncodedAccount(red.rpc, await findJugador(MAQUINA4, player));
    const pull = await findTiro(MAQUINA4, player, j.exists ? leerJugador(j.data).nextNonce : 0n);
    for (;;) {
      const a = await fetchEncodedAccount(red.rpc, pull, { commitment: "confirmed" });
      if (a.exists && leerTiro(a.data).status === "requested") {
        const d = Buffer.from(a.data);
        d[80] = 2;
        d.writeBigInt64LE(BigInt((await rpc(URL_LOCAL, "getBlockTime", [await rpc(URL_LOCAL, "getSlot")])) ?? Math.floor(Date.now() / 1000)), 131);
        d.set(tiers, 173);
        await truco("setAccount", pull, { data: d.toString("hex") });
        return pull;
      }
      await Bun.sleep(300);
    }
  }

  await bun("scripts/jugar.ts grifo");
  await Promise.all([oraculo(ana.address, [ANEJO, ANEJO, ANEJO, ANEJO, ESPADIN]), bun("scripts/jugar.ts tirar 5")]);
  await bun("scripts/jugar.ts puntos");
  for (let i = 0; i < 5; i++) await bun("scripts/jugar.ts vender 1"); // the old exit, unchanged
  liberado += 4n * 63_750_000n + 21_250_000n;
  igual("vender: 4 extra añejo and an espadín at 85%", await tiene(ana.address), 75_000_000n + liberado);
  await invariante("after 5 sales");
  await bun("scripts/jugar.ts acreditar --dry-run");
  igual("a dry run credits nothing", (await puntos())?.saldo ?? 0n, 0n);
  await bun("scripts/jugar.ts acreditar");
  igual("points: 4 x 75 + 25", (await puntos())!.saldo, 325n);
  await invariante("after crediting");
  await bun("scripts/jugar.ts acreditar"); // nothing left
  await bun("scripts/jugar.ts boost");
  igual("the boost: 10 points", (await puntos())!.saldo, 315n);
  await bun("scripts/jugar.ts boost", "already have a boost");
  await invariante("after the boost");

  console.log("\n== a pack paid with points: tirar_con_puntos -> the gacha's buy_pull, then draw and claim");
  const [suUsdc, vendedor] = [await tiene(ana.address), await tiene(m.seller)];
  await bun("scripts/jugar.ts tirar-con-puntos 1 --dry-run");
  igual("a dry run spends nothing", (await puntos())!.saldo, 315n);
  await Promise.all([oraculo(ana.address, [ESPADIN]), bun("scripts/jugar.ts tirar-con-puntos 1")]);
  igual("points after a pull: 315 - 300", (await puntos())!.saldo, 15n);
  igual("her test USDC is unchanged", await tiene(ana.address), suUsdc);
  igual("the seller got the 15 test USDC ticket", (await tiene(m.seller)) - vendedor, 15_000_000n);
  await invariante("after the pull paid with points");
  await bun("scripts/jugar.ts tirar-con-puntos 1", "costs 300 points; you have 15");
  await bun("scripts/jugar.ts vender 1");
  liberado += 21_250_000n;
  await bun("scripts/jugar.ts acreditar");
  const fin2 = (await puntos())!;
  igual("the espadín won with points, sold with the boost: 15 + 25 x 2", fin2.saldo, 65n);
  igual("the boost is used", fin2.boost, 0);
  await invariante("at the end");
  await bun("scripts/jugar.ts puntos");
  const pm = decodePuntosMesa(await fetchEncodedAccount(red.rpc, puntosMesa) as any).data;
  console.log(`  desk: emitidos ${pm.emitidos}, gastados ${pm.gastados}, respaldo ${pm.respaldo}`);
  igual("backing = points held x 0.05", pm.respaldo, (pm.emitidos - pm.gastados) * 50_000n);

  console.log(`\n== 5. cobrar and cambiar on the new binary, sent by the deployed client (${DESPLEGADO})`);
  const viejo = join(hilo, DESPLEGADO);
  mkdirSync(viejo);
  execFileSync("sh", ["-c", `git -C '${RAIZ}' archive ${DESPLEGADO} | tar -x -C '${viejo}'`]);
  symlinkSync(join(RAIZ, "node_modules"), join(viejo, "node_modules"));
  symlinkSync(join(RAIZ, "client/node_modules"), join(viejo, "client/node_modules"));
  for (const f of ["cobrar", "vender", "cambiar"]) {
    const ruta = `client/src/generated/instructions/${f}.ts`;
    igual(`${f}'s encoding is the deployed client's`, readFileSync(join(viejo, ruta), "utf8") === readFileSync(join(RAIZ, ruta), "utf8"), true);
  }
  const viejoJugar = (orden: string, falla?: string) => correr(["bun", "scripts/jugar.ts", ...orden.split(" ")], falla, viejo);
  const mesaDatos = decodeMesa(await fetchEncodedAccount(red.rpc, mesa, { commitment: "confirmed" }) as any).data;
  const tierToken = (t: number) => {
    const k = mesaDatos.tiers[t]!.kind as any;
    if (k.__kind !== "Fungible") throw new Error(`tier ${t} is not a token`);
    return { mint: k.mint as Address, amount: k.amount as bigint };
  };
  const nvda = tierToken(NVIDIA), bonk = tierToken(BONK);
  const ficha = async (mint: Address) => {
    const cuenta = await fetchEncodedAccount(red.rpc, mint, { commitment: "confirmed" });
    const [activo] = await findActivoPda({ mesa, mint });
    const a = decodeActivo(await fetchEncodedAccount(red.rpc, activo, { commitment: "confirmed" }) as any).data;
    const v = await fetchEncodedAccount(red.rpc, a.vault, { commitment: "confirmed" });
    const [suya] = await findAssociatedTokenPda({ owner: ana.address, mint, tokenProgram: cuenta.exists ? cuenta.programAddress : TOKEN_PROGRAM_ADDRESS });
    const s = await fetchEncodedAccount(red.rpc, suya, { commitment: "confirmed" });
    return {
      programa: cuenta.exists ? cuenta.programAddress : "none", reservado: a.reserved, boveda: v.exists ? Buffer.from(v.data).readBigUInt64LE(64) : 0n,
      suyo: s.exists ? Buffer.from(s.data).readBigUInt64LE(64) : 0n,
    };
  };
  const cubre = async (que: string, mint: Address) => {
    const f = await ficha(mint);
    igual(`${que}: the vault covers its reserve (${f.boveda} >= ${f.reservado})`, f.boveda >= f.reservado, true);
    return f;
  };
  const n0 = await ficha(nvda.mint), b0 = await ficha(bonk.mint);
  console.log(`  tNVDA ${nvda.mint}: owner program ${n0.programa}; tBONK ${bonk.mint}: owner program ${b0.programa}`);
  igual("tNVDA is a Token-2022 mint", n0.programa, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
  igual("tBONK is a classic SPL Token mint", b0.programa, TOKEN_PROGRAM_ADDRESS);
  await Promise.all([oraculo(ana.address, [NVIDIA, BLANCO, ESPADIN]), viejoJugar("tirar 3")]);
  await viejoJugar("estado"); // the posted prices' age, before swapping

  await viejoJugar("cobrar 1"); // the tNVDA voucher
  const n1 = await cubre("after cobrar, tNVDA", nvda.mint);
  igual("cobrar: tNVDA reserved fell by the voucher's amount", n0.reservado - n1.reservado, nvda.amount);
  igual("cobrar: she received the voucher's raw amount of tNVDA", n1.suyo - n0.suyo, nvda.amount);
  await invariante("after cobrar (USDC untouched)");

  await viejoJugar("cambiar 1 NVDAx"); // the blanco, into Token-2022 with a multiplier
  liberado += 12_750_000n; // its vender reserve: 15 x 85%
  const n2 = await cubre("after cambiar into tNVDA", nvda.mint);
  igual("cambiar into tNVDA: its reserve did not move", n2.reservado, n1.reservado);
  igual("cambiar into tNVDA: paid out of free inventory", n1.boveda - n2.boveda, n2.suyo - n1.suyo);
  console.log(`  received ${n2.suyo - n1.suyo} raw tNVDA for a 15 USDC blanco`);
  await invariante("after cambiar into tNVDA (Token-2022)");

  await viejoJugar("cambiar 1 BONK"); // the espadín, into classic SPL
  liberado += 21_250_000n; // 25 x 85%
  const b1 = await cubre("after cambiar into tBONK", bonk.mint);
  igual("cambiar into tBONK: its reserve did not move", b1.reservado, b0.reservado);
  igual("cambiar into tBONK: paid out of free inventory", b0.boveda - b1.boveda, b1.suyo - b0.suyo);
  console.log(`  received ${b1.suyo - b0.suyo} raw tBONK for a 25 USDC espadín`);
  await invariante("after cambiar into tBONK (classic SPL)");

  await bun("scripts/jugar.ts acreditar"); // the new client credits both swaps
  igual("points: 65 + 15 x 0.8 + 25 x 0.8", (await puntos())!.saldo, 65n + 12n + 20n);
  await invariante("after crediting the two swaps");
  await cubre("at the end, tNVDA", nvda.mint);
  await cubre("at the end, tBONK", bonk.mint);
  console.log("\nPOINTS REHEARSAL PASSED");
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
process.exit();
