/** Network, keys and sending, shared by every script. Devnet or a local network; anything else is refused. */
import {
  appendTransactionMessageInstructions, compileTransaction, createDefaultRpcTransport, createKeyPairSignerFromBytes, createSolanaRpc,
  createSolanaRpcFromTransport, createTransactionMessage, type RpcTransport,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, pipe, setTransactionMessageConfig, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
  type Address, type Base64EncodedWireTransaction, type Instruction, type KeyPairSigner, type Signature,
} from "@solana/kit";
import { readFileSync } from "node:fs";

export const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const LAZO = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Surfpool answers with the genesis hash of the network it forks, so a hash cannot tell a local fork
 * from devnet. RED_LOCAL=1 says "local", and only counts for a loopback address.
 */
export function clasificarRed(url: string, genesis: string, local: boolean): "devnet" | "local" {
  if (local && !LAZO.includes(new URL(url).hostname)) throw new Error("RED_LOCAL=1 needs a loopback SOLANA_RPC_URL");
  if (genesis === MAINNET) throw new Error("refused: this is mainnet");
  if (local) return "local";
  if (genesis === DEVNET) return "devnet";
  throw new Error(`refused: genesis ${genesis} is not devnet (for a local network set RED_LOCAL=1)`);
}

export type Rpc = ReturnType<typeof createSolanaRpc>;
export type Red = { rpc: Rpc; url: string; nombre: "devnet" | "local" };

/** Waits and repeats a request the RPC refused with 429: every request here is a read, a simulation or a resend of a signed transaction. */
export function conReintentos(base: RpcTransport, esperar = (ms: number) => Bun.sleep(ms), intentos = 7): RpcTransport {
  return (async (config: Parameters<RpcTransport>[0]) => {
    for (let i = 1; ; i++) {
      try {
        return await base(config);
      } catch (e) {
        const codigo = (e as { context?: { statusCode?: number } })?.context?.statusCode;
        if (i >= intentos || !(codigo === 429 || /\b429\b/.test(String((e as Error)?.message)))) throw e;
        await esperar(Math.min(500 * 2 ** i, 15_000));
      }
    }
  }) as RpcTransport;
}

export async function conectar(env = process.env): Promise<Red> {
  const url = env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
  const rpc = createSolanaRpcFromTransport(conReintentos(createDefaultRpcTransport({ url }))) as Rpc;
  return { rpc, url, nombre: clasificarRed(url, await rpc.getGenesisHash().send(), env.RED_LOCAL === "1") };
}

/** A Solana CLI keypair file. Its content is never printed, not even in an error. */
export async function leerLlave(ruta: string | undefined, variable: string): Promise<KeyPairSigner> {
  if (!ruta) throw new Error(`set ${variable} to the path of a keypair file`);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(JSON.parse(readFileSync(ruta, "utf8")));
  } catch {
    throw new Error(`${variable}: cannot read a keypair from ${ruta}`);
  }
  return createKeyPairSignerFromBytes(bytes);
}

/** Why a transaction was refused: the program's own error if the logs have it. */
export function motivo(err: unknown, logs: readonly string[] | null | undefined): string {
  for (const l of logs ?? []) {
    const m = /Error Code: (\w+)\..*Error Message: (.*?)\.?$/.exec(l);
    if (m) return `${m[1]}: ${m[2]}`;
  }
  const pista = (logs ?? []).find((l) => /already in use|insufficient|Error:/i.test(l));
  return `${JSON.stringify(err, (_, v) => (typeof v === "bigint" ? Number(v) : v))}${pista ? ` (${pista})` : ""}`;
}

export class Rechazada extends Error {}

type Limites = { computeUnitLimit: number; loadedAccountsDataSizeLimit: number };
const TOPE: Limites = { computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024 };

// Every script sends v1 transactions (4,096 bytes), so opening and arming fit in one.
async function mensaje(red: Red, pagador: KeyPairSigner, ixs: Instruction[], limites: Limites) {
  const { value } = await red.rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  return pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(pagador, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(value, m),
    (m) => setTransactionMessageConfig(limites, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
}

export type Simulacion = { cu: number; bytes: number; costo: bigint; limites: Limites };

/** Simulates and returns what the payer would spend, fee included. Throws `Rechazada` if it would fail. */
export async function simular(red: Red, pagador: KeyPairSigner, ixs: Instruction[]): Promise<Simulacion> {
  const tx = compileTransaction(await mensaje(red, pagador, ixs, TOPE));
  const wire = getBase64EncodedWireTransaction(tx);
  const { value: antes } = await red.rpc.getBalance(pagador.address, { commitment: "confirmed" }).send();
  const { value: v } = await red.rpc
    .simulateTransaction(wire as Base64EncodedWireTransaction, {
      encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true,
      accounts: { addresses: [pagador.address], encoding: "base64" },
    })
    .send();
  if (v.err) throw new Rechazada(motivo(v.err, v.logs));
  const datos = Number((v as { loadedAccountsDataSize?: number }).loadedAccountsDataSize ?? TOPE.loadedAccountsDataSizeLimit);
  return {
    cu: Number(v.unitsConsumed), bytes: Buffer.from(wire, "base64").length, costo: antes - (v.accounts[0]?.lamports ?? antes),
    // The simulation's exact cost has no margin, and an account created meanwhile adds to the data size.
    limites: {
      computeUnitLimit: Math.min(TOPE.computeUnitLimit, Math.ceil(Number(v.unitsConsumed) * 1.2) + 5_000),
      loadedAccountsDataSizeLimit: Math.min(TOPE.loadedAccountsDataSizeLimit, (Math.ceil(datos / 32_768) + 1) * 32_768),
    },
  };
}

/** Simulates, signs, sends and waits for `confirmed`. */
export async function enviar(red: Red, pagador: KeyPairSigner, ixs: Instruction[]): Promise<Signature> {
  const { limites } = await simular(red, pagador, ixs);
  const tx = await signTransactionMessageWithSigners(await mensaje(red, pagador, ixs, limites));
  const firma = getSignatureFromTransaction(tx);
  const wire = getBase64EncodedWireTransaction(tx);
  // The simulation above already ran; resending the same signature is harmless.
  for (let i = 0; i < 60; i++) {
    if (i % 5 === 0) await red.rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: true }).send().catch((e) => { if (i === 0) throw e; });
    const r = await red.rpc.getSignatureStatuses([firma]).send().catch(() => null); // a 429 is retried
    const s = r?.value[0];
    if (s?.err) throw new Rechazada(`${firma}: ${motivo(s.err, [])}`);
    if (s && s.confirmationStatus !== "processed") return firma;
    await Bun.sleep(1_000);
  }
  throw new Error(`${firma} was not confirmed in 60s. It may still land: run the command again, it continues from the chain's state`);
}

/** The chain's clock: what the program compares times with. */
export async function reloj(red: Red): Promise<bigint> {
  const { value } = await red.rpc.getAccountInfo("SysvarC1ock11111111111111111111111111111111" as Address, { encoding: "base64", commitment: "confirmed" }).send();
  return Buffer.from(value!.data[0], "base64").readBigInt64LE(32);
}

export const enSol = (lamports: bigint) => (Number(lamports) / 1e9).toFixed(6);
export const enlace = (red: Red, firma: string) => (red.nombre === "devnet" ? `https://explorer.solana.com/tx/${firma}?cluster=devnet` : `${firma} (local)`);
