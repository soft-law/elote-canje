import type { EstadoEscala } from "./cotizar.ts";

export type Mint = { programa: string; decimales: number; emision: boolean; congelar: boolean; extensiones: string[]; escala: EstadoEscala | null; slot: number };

/** Read-only: one getMultipleAccounts call against mainnet. Throws if a mint is missing. */
export async function leerMints(mints: string[], rpc = process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com"): Promise<Map<string, Mint>> {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "price-feeder/0.1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [mints, { encoding: "jsonParsed", commitment: "finalized" }] }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Solana RPC: HTTP ${res.status}`);
  const r: any = await res.json();
  if (r.error) throw new Error(`Solana RPC: ${r.error.message}`);
  return new Map(
    mints.map((mint, i) => {
      const v = r.result.value[i];
      if (v?.data?.parsed?.type !== "mint") throw new Error(`${mint} is not a token mint on mainnet`);
      const info = v.data.parsed.info;
      const ext: any[] = info.extensions ?? [];
      return [mint, {
        programa: v.data.program, decimales: info.decimals, emision: info.mintAuthority !== null, congelar: info.freezeAuthority !== null,
        extensiones: ext.map((e) => e.extension), escala: ext.find((e) => e.extension === "scaledUiAmountConfig")?.state ?? null, slot: r.result.context.slot,
      }];
    }),
  );
}
