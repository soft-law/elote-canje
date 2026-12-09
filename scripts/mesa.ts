/** Reads a desk from the chain: the machine's address is all a script needs to know. */
import { address, fetchEncodedAccounts, getBase58Decoder, type Address } from "@solana/kit";
import { readFileSync } from "node:fs";
import { ACTIVO_DISCRIMINATOR, ELOTE_CANJE_PROGRAM_ADDRESS, fetchMesa, findMesaPda, leerActivos, type Activo, type EstadoActivo, type Mesa } from "../client/src/index.ts";
import activosJson from "./precios/activos.json";
import type { Red } from "./red.ts";

/** Where a network's addresses are kept. MONTAJE=prueba: those of the trial machine; multi: the multiplier's, and so on. */
export const despliegue = (red: Pick<Red, "nombre">, env: Record<string, string | undefined> = process.env) =>
  new URL(`../despliegues/${red.nombre}${env.MONTAJE ? `-${env.MONTAJE}` : ""}.json`, import.meta.url);

/** MAQUINA, or the machine written by `montar mesa` in despliegues/<network>.json. */
export function maquina(red: Pick<Red, "nombre">, env: Record<string, string | undefined> = process.env): Address {
  if (env.MAQUINA) return address(env.MAQUINA);
  try {
    return address(JSON.parse(readFileSync(despliegue(red, env), "utf8")).machine);
  } catch {
    throw new Error("set MAQUINA to the machine's address (there is no despliegues file for this network)");
  }
}

/** The machine of a file in despliegues/, by its name: devnet, devnet-prueba, devnet-multi... */
export const maquinaDe = (nombre: string): Address =>
  address(JSON.parse(readFileSync(new URL(`../despliegues/${nombre}.json`, import.meta.url), "utf8")).machine);

export type Ficha = EstadoActivo & { simbolo: string; mint: Address; tokenProgram: Address };

/**
 * The tokens `cambiar` can pay with: those the tiers promise, in tier order (scripts count on it), then the
 * ones registered only for exchange, by address. USDC is not one.
 */
export function mintsDeLaMesa(deLosNiveles: Address[], registrados: Address[], usdc: Address): Address[] {
  const primero = [...new Set(deLosNiveles)];
  const resto = [...new Set(registrados)].filter((m) => m !== usdc && !primero.includes(m)).sort();
  return [...primero, ...resto];
}

/** Every mint registered at the desk: its `Activo` accounts, found by discriminator and desk. */
async function registrados(red: Red, mesa: Address): Promise<Address[]> {
  const b58 = getBase58Decoder();
  const cuentas = await red.rpc
    .getProgramAccounts(ELOTE_CANJE_PROGRAM_ADDRESS, {
      encoding: "base64", commitment: "confirmed", dataSlice: { offset: 40, length: 32 },
      filters: [
        { memcmp: { offset: 0n, bytes: b58.decode(ACTIVO_DISCRIMINATOR) as never, encoding: "base58" } },
        { memcmp: { offset: 8n, bytes: mesa as never, encoding: "base58" } },
      ],
    })
    .send();
  return cuentas.map((c) => b58.decode(Buffer.from(c.account.data[0], "base64")) as Address);
}

/** The tokens of the desk (see `mintsDeLaMesa`), each with its account. */
export async function leerFichas(red: Red, machine: Address, now: bigint): Promise<{ mesa: Mesa; fichas: Ficha[] }> {
  const [pda] = await findMesaPda({ machine });
  const mesa = (await fetchMesa(red.rpc, pda)).data;
  const deLosNiveles = mesa.tiers.flatMap((t) => (t.kind.__kind === "Fungible" ? [t.kind.mint] : []));
  const mints = mintsDeLaMesa(deLosNiveles, await registrados(red, pda), mesa.usdcMint);
  const [estados, cuentas] = await Promise.all([leerActivos(red.rpc, machine, mints, now), fetchEncodedAccounts(red.rpc, mints)]);
  const fichas = estados.map((e, i) => {
    const c = cuentas[i]!;
    if (!c.exists) throw new Error(`${c.address} does not exist`);
    return { ...e, mint: c.address, tokenProgram: c.programAddress, simbolo: simboloDe(e.activo) };
  });
  return { mesa, fichas };
}

/** The symbol of the mainnet token this one stands for. */
const simboloDe = (a: Activo) => activosJson.find((x) => x.mint === a.mirrors)?.simbolo ?? a.mint;
