/**
 * Sends `init_era`, once, right after the upgrade that brings `liberar`: it records the time from which a
 * `cambiar` past its window keeps its reserve for `liberar`. Anyone can pay for it.
 *
 * Usage: PAGADOR_KEYPAIR=<any funded key> bun scripts/era.ts [--dry-run]
 * env: SOLANA_RPC_URL, RED_LOCAL
 */
import { fetchMaybeEra, findEraPda, getInitEraInstructionAsync } from "../client/src/index.ts";
import { conectar, enlace, enSol, enviar, leerLlave, simular } from "./red.ts";

const red = await conectar();
const pagador = await leerLlave(process.env.PAGADOR_KEYPAIR, "PAGADOR_KEYPAIR");
const [era] = await findEraPda();
const ya = await fetchMaybeEra(red.rpc, era, { commitment: "confirmed" });
if (ya.exists) {
  console.log(`already done: era ${era} since ${ya.data.desde} (${new Date(Number(ya.data.desde) * 1000).toISOString()})`);
} else {
  const ix = await getInitEraInstructionAsync({ payer: pagador });
  if (process.argv.includes("--dry-run")) {
    const s = await simular(red, pagador, [ix]);
    console.log(`dry run on ${red.nombre}: init_era would pass, ${s.cu} CU, ${enSol(s.costo)} SOL from ${pagador.address}`);
  } else {
    const firma = await enviar(red, pagador, [ix]);
    const e = await fetchMaybeEra(red.rpc, era, { commitment: "confirmed" });
    if (!e.exists) throw new Error(`FAILED: ${firma} confirmed and era ${era} does not exist`);
    console.log(`init_era on ${red.nombre}: era ${era} since ${e.data.desde} (${new Date(Number(e.data.desde) * 1000).toISOString()})\n  ${enlace(red, firma)}`);
  }
}
