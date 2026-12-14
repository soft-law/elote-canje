/**
 * Rehearsal on a LOCAL network of the fair's three multipliers on one test USDC. Surfpool forks devnet read-only,
 * so the gacha, the desk and Metaplex Core are devnet's own binaries. Nothing is sent to devnet.
 * Faked: SOL from the local airdrop, a fresh local authority and feeder.
 * Usage: bun scripts/ensayo/feria.ts   (needs surfpool)
 */
import { TOKEN_PROGRAM_ADDRESS, findAssociatedTokenPda } from "@solana-program/token";
import { fetchEncodedAccount, generateKeyPairSigner, type Address, type KeyPairSigner } from "@solana/kit";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conectar, enSol, leerLlave } from "../red.ts";

const RAIZ = new URL("../../", import.meta.url).pathname;
const PUERTO = 18_899;
const URL_LOCAL = `http://127.0.0.1:${PUERTO}`;
const LLAVES = join(RAIZ, "keys/ensayo");
const FERIA = ["feria-5", "feria-15", "feria-50"] as const;
const SOL = 3_040_000_000n;

async function rpc(method: string, params: unknown[] = []): Promise<any> {
  const r: any = await (await fetch(URL_LOCAL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`);
  return r.result;
}
const igual = (que: string, es: unknown, debe: unknown) => {
  if (es !== debe) throw new Error(`FAILED ${que}: ${es}, expected ${debe}`);
  console.log(`  OK ${que}: ${es}`);
};
async function llave(nombre: string, lamports: bigint): Promise<{ ruta: string; s: KeyPairSigner }> {
  const ruta = join(LLAVES, `${nombre}.json`);
  const s = await generateKeyPairSigner(true);
  const [k, p] = await Promise.all([crypto.subtle.exportKey("pkcs8", s.keyPair.privateKey), crypto.subtle.exportKey("raw", s.keyPair.publicKey)]);
  writeFileSync(ruta, JSON.stringify([...new Uint8Array(k).slice(-32), ...new Uint8Array(p)]), { mode: 0o600 });
  if (lamports) await rpc("requestAirdrop", [s.address, Number(lamports)]);
  return { ruta, s: await leerLlave(ruta, nombre) };
}
const env: Record<string, string> = { ...(process.env as Record<string, string>), RED_LOCAL: "1", SOLANA_RPC_URL: URL_LOCAL, MAQUINA: "" };
async function correr(montaje: string, orden: string, falla?: string): Promise<string> {
  console.log(`\n$ MONTAJE=${montaje} ${orden}`);
  const p = Bun.spawn(["bun", ...orden.split(" ")], { cwd: RAIZ, env: { ...env, MONTAJE: montaje }, stdout: "pipe", stderr: "pipe" });
  const [a, b, salida] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  const texto = (a + b).trimEnd();
  console.log(texto.split("\n").slice(-14).join("\n").replace(/^/gm, "  "));
  if (falla ? salida === 0 || !texto.includes(falla) : salida !== 0) throw new Error(`FAILED: exit ${salida}${falla ? `, expected a refusal with "${falla}"` : ""}`);
  return texto;
}

const hilo = mkdtempSync(join(tmpdir(), "elote-feria-"));
const surfpool = Bun.spawn(["surfpool", "start", "--ci", "--no-deploy", "--network", "devnet", "--port", String(PUERTO), "--ws-port", String(PUERTO + 1)], {
  cwd: hilo, env: { ...process.env, NO_DNA: "1" }, stdout: "ignore", stderr: "ignore",
});

async function ensayo() {
  for (let i = 0; ; i++) {
    if (surfpool.exitCode !== null) throw new Error(`surfpool stopped: is port ${PUERTO} free?`);
    if (await rpc("getHealth").catch(() => null)) break;
    if (i === 60) throw new Error("surfpool did not start");
    await Bun.sleep(500);
  }
  await rpc("surfnet_getSurfnetInfo");
  rmSync(LLAVES, { recursive: true, force: true });
  mkdirSync(LLAVES, { recursive: true });
  const autoridad = await llave("autoridad", SOL);
  const alimentador = await llave("alimentador", 0n);
  Object.assign(env, { AUTORIDAD_KEYPAIR: autoridad.ruta, ALIMENTADOR: alimentador.s.address, ALIMENTADOR_KEYPAIR: alimentador.ruta });
  Object.assign(process.env, { RED_LOCAL: "1", SOLANA_RPC_URL: URL_LOCAL });
  const red = await conectar();
  const saldo = async (a: Address) => (await red.rpc.getBalance(a, { commitment: "confirmed" }).send()).value;

  console.log("== setup: one mint, three desks");
  await correr(FERIA[0], "scripts/montar/montar.ts mints");
  igual("the sisters find the mints made", (await correr(FERIA[1], "scripts/montar/montar.ts mints")).includes("already done"), true);
  await correr(FERIA[0], "scripts/montar/montar.ts mesa");
  await correr(FERIA[0], "scripts/montar/montar.ts fondear");
  await correr(FERIA[0], "scripts/precios/alimentador.ts --once");
  await correr(FERIA[0], "scripts/montar/montar.ts abrir", "shares this test USDC");
  for (const m of FERIA.slice(1)) {
    await correr(m, "scripts/montar/montar.ts mesa");
    await correr(m, "scripts/montar/montar.ts fondear");
    await correr(m, "scripts/precios/alimentador.ts --once");
  }
  for (const m of FERIA) await correr(m, "scripts/montar/montar.ts abrir");
  for (const m of FERIA) for (const paso of ["mints", "mesa", "fondear", "abrir"]) if (!(await correr(m, `scripts/montar/montar.ts ${paso}`)).includes("already done")) throw new Error(`FAILED: ${m} ${paso} is not idempotent`);
  const fondeo = { "feria-5": "1000", "feria-15": "3000", "feria-50": "10000" };
  for (const m of FERIA) {
    env.PUNTOS_FONDEO = fondeo[m];
    await correr(m, "scripts/montar/montar.ts puntos");
  }
  console.log(`\n  setup cost, feeder's SOL included: ${enSol(SOL - (await saldo(autoridad.s.address)))} SOL`);

  console.log("\n== one faucet claim for the three");
  const d = FERIA.map((m) => JSON.parse(readFileSync(join(RAIZ, `despliegues/local-${m}.json`), "utf8")));
  igual("one test USDC for the three desks", new Set(d.map((x) => x.tokens.tUSDC.mint)).size, 1);
  igual("three machines", new Set(d.map((x) => x.machine)).size, 3);
  const ana = await llave("ana", 100_000_000n);
  env.JUGADOR_KEYPAIR = ana.ruta;
  await correr(FERIA[0], "scripts/jugar.ts grifo");
  const [ata] = await findAssociatedTokenPda({ owner: ana.s.address, mint: d[0].tokens.tUSDC.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const a = await fetchEncodedAccount(red.rpc, ata, { commitment: "confirmed" });
  igual("test USDC from the faucet", a.exists && Buffer.from(a.data).readBigUInt64LE(64), 150_000_000n);
  await correr(FERIA[2], "scripts/jugar.ts grifo", "FaucetCooldown");
  for (const m of FERIA) await correr(m, "scripts/jugar.ts estado").catch((e) => console.log(`  (estado: ${e.message})`));
}

await ensayo().then(() => console.log("\nREHEARSAL PASSED"), (e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
surfpool.kill();
for (const m of FERIA) rmSync(join(RAIZ, `despliegues/local-${m}.json`), { force: true });
rmSync(LLAVES, { recursive: true, force: true });
rmSync(hilo, { recursive: true, force: true });
