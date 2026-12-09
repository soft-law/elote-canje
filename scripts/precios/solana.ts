import type { EstadoEscala } from "./cotizar.ts";

export type Extension = { extension: string; state?: Record<string, unknown> };
export type Mint = {
  programa: string; decimales: number; emision: boolean; congelar: boolean; extensiones: string[]; escala: EstadoEscala | null; slot: number;
  /** As the RPC parses them, with their state: the screen checks them against the desk's allow-list. */
  detalle: Extension[];
};

/** Read-only: getMultipleAccounts against mainnet, 100 at a time. A missing account or a non-mint maps to null. */
export async function leerMints(mints: string[], rpc = process.env.SOLANA_MAINNET_RPC || "https://api.mainnet-beta.solana.com"): Promise<Map<string, Mint | null>> {
  const todo = new Map<string, Mint | null>();
  for (let i = 0; i < mints.length; i += 100) {
    const parte = mints.slice(i, i + 100);
    let r: any;
    for (let intento = 1; ; intento++) {
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "price-feeder/0.1" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [parte, { encoding: "jsonParsed", commitment: "finalized" }] }),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        r = await res.json();
        break;
      }
      if (intento >= 5 || (res.status !== 429 && res.status < 500)) throw new Error(`Solana RPC: HTTP ${res.status}`);
      await Bun.sleep(2000 * intento);
    }
    if (r.error) throw new Error(`Solana RPC: ${r.error.message}`);
    parte.forEach((mint, j) => {
      const v = r.result.value[j];
      if (v?.data?.parsed?.type !== "mint") return void todo.set(mint, null);
      const info = v.data.parsed.info;
      const ext: Extension[] = info.extensions ?? [];
      todo.set(mint, {
        programa: v.data.program, decimales: info.decimals, emision: info.mintAuthority !== null, congelar: info.freezeAuthority !== null,
        extensiones: ext.map((e) => e.extension), escala: (ext.find((e) => e.extension === "scaledUiAmountConfig")?.state as EstadoEscala | undefined) ?? null,
        slot: r.result.context.slot, detalle: ext,
      });
    });
  }
  return todo;
}
