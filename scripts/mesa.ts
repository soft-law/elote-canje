/** Reads a desk from the chain: the machine's address is all a script needs to know. */
import { address, fetchEncodedAccounts, type Address } from "@solana/kit";
import { readFileSync } from "node:fs";
import { fetchMesa, findMesaPda, leerActivos, type Activo, type EstadoActivo, type Mesa } from "../client/src/index.ts";
import activosJson from "./precios/activos.json";
import type { Red } from "./red.ts";

/** Where a network's addresses are kept. MONTAJE=prueba: those of the trial machine. */
export const despliegue = (red: Pick<Red, "nombre">, env: Record<string, string | undefined> = process.env) =>
  new URL(`../despliegues/${red.nombre}${env.MONTAJE === "prueba" ? "-prueba" : ""}.json`, import.meta.url);

/** MAQUINA, or the machine written by `montar mesa` in despliegues/<network>.json. */
export function maquina(red: Pick<Red, "nombre">, env: Record<string, string | undefined> = process.env): Address {
  if (env.MAQUINA) return address(env.MAQUINA);
  try {
    return address(JSON.parse(readFileSync(despliegue(red, env), "utf8")).machine);
  } catch {
    throw new Error("set MAQUINA to the machine's address (there is no despliegues file for this network)");
  }
}

export type Ficha = EstadoActivo & { simbolo: string; mint: Address; tokenProgram: Address };

/** The tokens promised by the desk's tiers, each with its account. */
export async function leerFichas(red: Red, machine: Address, now: bigint): Promise<{ mesa: Mesa; fichas: Ficha[] }> {
  const [pda] = await findMesaPda({ machine });
  const mesa = (await fetchMesa(red.rpc, pda)).data;
  const mints = [...new Set(mesa.tiers.flatMap((t) => (t.kind.__kind === "Fungible" ? [t.kind.mint] : [])))];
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
