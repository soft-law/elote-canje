import { comparar, leerJsonExacto, leerPrecio, type Json, type Precio } from "./precio.ts";

export type Plan = "keyless" | "demo" | "pro";
export type Config = { plan: Plan; clave?: string };
export type Observacion = { usd: Precio; actualizadoEn: number };
export type Referencia = { precio: Precio; mercados: number };
export type Candidato = { id: string; simbolo: string; nombre: string; imagen: string | null };
export type Rwa = { id: string; nombre: string; clase: string; imagen: string | null };
export type TokenRwa = { id: string; simbolo: string; nombre: string; mint: string; emisor: string };
export type Mercado = { volumen24h: number | null; capitalizacion: number | null; vistoDesde: string | null; nombre?: string; imagen?: string | null };

export class ErrorConfig extends Error {}
export class ErrorCoinGecko extends Error {
  constructor(mensaje: string, readonly estado?: number) {
    super(mensaje);
  }
}

const INTENTOS = 4;
const TIEMPO_MS = 15_000;
const ESPERA_MAX_MS = 60_000;
const CABECERA = { keyless: null, demo: "x-cg-demo-api-key", pro: "x-cg-pro-api-key" } as const;

export function configDesdeEnv(env: Record<string, string | undefined>): Config {
  const clave = env.COINGECKO_API_KEY?.trim() || undefined;
  // A key alone is the Analyst (pro) key: the restart command sets only COINGECKO_API_KEY.
  const texto = env.COINGECKO_PLAN?.trim().toLowerCase() || (clave ? "pro" : "keyless");
  const plan = texto === "analyst" ? "pro" : texto;
  if (plan !== "keyless" && plan !== "demo" && plan !== "pro") throw new ErrorConfig("COINGECKO_PLAN must be keyless, demo or pro");
  if (plan === "keyless") return { plan };
  if (!clave) throw new ErrorConfig(`COINGECKO_PLAN=${plan} needs COINGECKO_API_KEY`);
  return { plan, clave };
}

type Deps = { fetch: (url: string, init: RequestInit) => Promise<Response>; esperar: (ms: number) => Promise<void> };

export class CoinGecko {
  readonly plan: Plan;
  #clave?: string; // private field: not shown by console.log or inspect
  #deps: Deps;

  constructor(config: Config, deps: Deps = { fetch: (u, i) => fetch(u, i), esperar: (ms) => Bun.sleep(ms) }) {
    this.plan = config.plan;
    this.#clave = config.clave;
    this.#deps = deps;
  }

  /** Exact prices for many coins in one call. A coin with no usable price maps to null. */
  async precios(ids: string[]): Promise<Map<string, Observacion | null>> {
    const r = objeto(
      await this.#pedir("simple/price", { ids: ids.join(","), vs_currencies: "usd", include_last_updated_at: "true", precision: "full" }),
    );
    return new Map(ids.map((id) => [id, observacion(r[id])]));
  }

  async mercados(ids: string[]): Promise<Map<string, Mercado>> {
    const r = lista(await this.#pedir("coins/markets", { vs_currency: "usd", ids: ids.join(","), per_page: "250" }));
    return new Map(
      r.map(objeto).map((m) => {
        const fechas = [m.ath_date, m.atl_date].filter((f): f is string => typeof f === "string" && !Number.isNaN(Date.parse(f)));
        return [String(m.id), { volumen24h: numero(m.total_volume), capitalizacion: numero(m.market_cap), vistoDesde: fechas.sort()[0] ?? null, nombre: String(m.name), imagen: typeof m.image === "string" ? m.image : null }];
      }),
    );
  }

  /** CoinGecko id -> Solana mint, from the full coin list (one large call). */
  async mintsSolana(ids: string[]): Promise<Map<string, string | null>> {
    const quiero = new Set(ids);
    const r = lista(await this.#pedir("coins/list", { include_platform: "true" })).map(objeto);
    return new Map(
      r.filter((c) => quiero.has(String(c.id))).map((c) => {
        const mint = objeto(c.platforms ?? {}).solana;
        return [String(c.id), typeof mint === "string" ? mint : null];
      }),
    );
  }

  /** Needs a key. USD held in all pools on the token's own side. 30 mints per call, the API's limit. */
  async liquidez(mints: string[]): Promise<Map<string, number | null>> {
    const todo = new Map<string, number | null>();
    for (let i = 0; i < mints.length; i += 30) {
      const r = objeto(await this.#pedir(`onchain/networks/solana/tokens/multi/${mints.slice(i, i + 30).join(",")}`));
      for (const d of lista(r.data ?? [])) {
        const a = objeto(objeto(d).attributes ?? {});
        todo.set(String(a.address), numero(a.total_reserve_in_usd));
      }
    }
    return todo;
  }

  /** The largest coins of a category (e.g. solana-meme-coins), by market cap. */
  async categoria(categoria: string, cuantos: number): Promise<Candidato[]> {
    const r = lista(await this.#pedir("coins/markets", { vs_currency: "usd", category: categoria, order: "market_cap_desc", per_page: String(cuantos) }));
    return r.map(objeto).map((m) => ({ id: String(m.id), simbolo: String(m.symbol), nombre: String(m.name), imagen: typeof m.image === "string" ? m.image : null }));
  }

  /** The largest tokenized assets (stocks, ETFs, commodities) by tokenized market cap. */
  async rwas(cuantos: number): Promise<Rwa[]> {
    const r = lista(await this.#pedir("rwas/markets", { per_page: String(cuantos) }));
    return r.map(objeto).map((m) => ({ id: String(m.id), nombre: String(m.name), clase: String(m.asset_type), imagen: typeof m.image === "string" ? m.image : null }));
  }

  /** The tokens of one tokenized asset that have a Solana mint, with their issuer. */
  async tokensSolana(rwaId: string): Promise<TokenRwa[]> {
    const r = objeto(await this.#pedir(`rwas/${rwaId}`, { tokens: "true" }));
    return lista(r.tokens ?? []).map(objeto).flatMap((t) => {
      const mint = objeto(t.platforms ?? {}).solana;
      if (typeof mint !== "string" || !mint) return [];
      return [{ id: String(t.id), simbolo: String(t.symbol), nombre: String(t.name), mint, emisor: String(objeto(t.issuer_details ?? {}).id ?? "") }];
    });
  }

  /** Needs a key. Percentage of supply in the top 10 wallets, exchanges and treasuries included. */
  async top10(mint: string): Promise<number | null> {
    const r = objeto(await this.#pedir(`onchain/networks/solana/tokens/${mint}/info`));
    const h = objeto(objeto(objeto(r.data ?? {}).attributes ?? {}).holders ?? {});
    return numero(objeto(h.distribution_percentage ?? {}).top_10);
  }

  /** Proxy for the underlying share price. See referenciaDeDerivados. */
  async referencia(rwaId: string, ahora: number): Promise<Referencia | null> {
    const r = await this.#pedir("derivatives", { rwa_ids: rwaId, contract_type: "perpetual", order: "open_interest_desc" });
    return referenciaDeDerivados(lista(r), rwaId, ahora);
  }

  async #pedir(ruta: string, params: Record<string, string> = {}): Promise<Json> {
    const base = this.plan === "pro" ? "https://pro-api.coingecko.com/api/v3/" : "https://api.coingecko.com/api/v3/";
    const url = `${base}${ruta}?${new URLSearchParams(params)}`;
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "price-feeder/0.1" };
    const cabecera = CABECERA[this.plan];
    if (cabecera && this.#clave) headers[cabecera] = this.#clave;

    for (let intento = 1; ; intento++) {
      let espera = 1000 * 2 ** intento;
      let fallo: ErrorCoinGecko;
      try {
        const res = await this.#deps.fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(TIEMPO_MS) });
        const texto = await res.text();
        if (res.ok) {
          try {
            return leerJsonExacto(texto);
          } catch {
            throw new ErrorCoinGecko(`${ruta}: response is not JSON`, res.status);
          }
        }
        fallo = new ErrorCoinGecko(this.#limpiar(`${ruta}: HTTP ${res.status} ${detalle(texto)}`), res.status);
        if (res.status !== 429 && res.status < 500) throw fallo;
        const pedido = Number(res.headers.get("retry-after"));
        if (pedido > 0) espera = pedido * 1000;
      } catch (e) {
        if (e instanceof ErrorCoinGecko) throw e;
        fallo = new ErrorCoinGecko(this.#limpiar(`${ruta}: ${e instanceof Error ? e.message : "network error"}`));
      }
      if (intento >= INTENTOS) throw fallo;
      await this.#deps.esperar(Math.min(espera, ESPERA_MAX_MS));
    }
  }

  #limpiar(s: string): string {
    return this.#clave ? s.replaceAll(this.#clave, "[key]") : s;
  }
}

/**
 * CoinGecko has no endpoint for the official share price: /rwas/* is the tokenized market by definition.
 * The closest is the `index` each perpetual exchange publishes for the stock (/derivatives).
 * This takes the median of up to 9 largest by open interest, traded in the last 15 minutes; fewer than 3 gives null.
 * It is a proxy: when the stock market is closed each exchange builds its index its own way.
 */
export function referenciaDeDerivados(tickers: Json[], rwaId: string, ahora: number): Referencia | null {
  const indices = tickers
    .map(objeto)
    .filter((t) => t.rwa_id === rwaId && t.contract_type === "perpetual" && ahora - (numero(t.last_traded_at) ?? 0) <= 900)
    .sort((a, b) => (numero(b.open_interest) ?? 0) - (numero(a.open_interest) ?? 0))
    .map((t) => precioONulo(t.index))
    .filter((p) => p !== null)
    .slice(0, 9)
    .sort(comparar);
  if (indices.length < 3) return null;
  return { precio: indices[Math.floor((indices.length - 1) / 2)]!, mercados: indices.length };
}

function observacion(j: Json | undefined): Observacion | null {
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const en = numero(j.last_updated_at);
  if (typeof j.usd !== "string" || en === null || !Number.isSafeInteger(en)) return null;
  try {
    return { usd: leerPrecio(j.usd), actualizadoEn: en }; // zero is kept: the feeder reports it
  } catch {
    return null;
  }
}

function precioONulo(j: Json | undefined): Precio | null {
  try {
    const p = typeof j === "string" ? leerPrecio(j) : null;
    return p && p.mantisa > 0n ? p : null;
  } catch {
    return null;
  }
}

function detalle(texto: string): string {
  try {
    const r = objeto(leerJsonExacto(texto));
    const s = objeto(r.status ?? {});
    const codigo = String(r.error_code ?? s.error_code ?? "");
    const pista = codigo === "10010" || codigo === "10011" ? " (COINGECKO_PLAN does not match the key)" : "";
    return `${codigo} ${String(s.error_message ?? r.error ?? "").slice(0, 200)}${pista}`;
  } catch {
    return "";
  }
}

/** For sizes, dates and percentages only. Prices never go through here. */
function numero(j: Json | undefined): number | null {
  if (typeof j !== "string" || j === "") return null;
  const n = Number(j);
  return Number.isFinite(n) ? n : null;
}
function objeto(j: Json): { [k: string]: Json } {
  if (j === null || typeof j !== "object" || Array.isArray(j)) throw new ErrorCoinGecko("unexpected response shape: wanted an object");
  return j;
}
function lista(j: Json): Json[] {
  if (!Array.isArray(j)) throw new ErrorCoinGecko("unexpected response shape: wanted a list");
  return j;
}
