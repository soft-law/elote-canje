import { expect, test } from "bun:test";
import { CoinGecko, ErrorConfig, ErrorCoinGecko, configDesdeEnv, referenciaDeDerivados } from "./coingecko.ts";
import { aDecimal } from "./precio.ts";

const CLAVE = "CG-secret-123";
type Llamada = { url: string; init: RequestInit };
function falso(...respuestas: (Response | Error)[]) {
  const llamadas: Llamada[] = [];
  const esperas: number[] = [];
  return {
    llamadas, esperas,
    deps: {
      fetch: async (url: string, init: RequestInit) => {
        llamadas.push({ url, init });
        const r = respuestas.shift();
        if (!r) throw new Error("no more responses");
        if (r instanceof Error) throw r;
        return r;
      },
      esperar: async (ms: number) => void esperas.push(ms),
    },
  };
}
const bien = () => new Response('{"bonk":{"usd":1.93e-06,"last_updated_at":1796715556}}');

test("host and header per plan", async () => {
  for (const [plan, host, cabecera] of [
    ["keyless", "https://api.coingecko.com/", null],
    ["demo", "https://api.coingecko.com/", "x-cg-demo-api-key"],
    ["pro", "https://pro-api.coingecko.com/", "x-cg-pro-api-key"],
  ] as const) {
    const f = falso(bien());
    await new CoinGecko({ plan, clave: cabecera ? CLAVE : undefined }, f.deps).precios(["bonk"]);
    const { url, init } = f.llamadas[0]!;
    const h = new Headers(init.headers);
    expect(url.startsWith(host)).toBe(true);
    expect(url).not.toContain(CLAVE);
    expect(h.get("x-cg-demo-api-key")).toBe(cabecera === "x-cg-demo-api-key" ? CLAVE : null);
    expect(h.get("x-cg-pro-api-key")).toBe(cabecera === "x-cg-pro-api-key" ? CLAVE : null);
    expect(init.redirect).toBe("error"); // a redirect must not carry the key elsewhere
  }
});

test("environment", () => {
  expect(configDesdeEnv({})).toEqual({ plan: "keyless" });
  expect(configDesdeEnv({ COINGECKO_API_KEY: CLAVE, COINGECKO_PLAN: "pro" })).toEqual({ plan: "pro", clave: CLAVE });
  expect(configDesdeEnv({ COINGECKO_API_KEY: CLAVE, COINGECKO_PLAN: "analyst" })).toEqual({ plan: "pro", clave: CLAVE });
  // The restart command sets only the key: that is the Analyst (pro) key.
  expect(configDesdeEnv({ COINGECKO_API_KEY: CLAVE })).toEqual({ plan: "pro", clave: CLAVE });
  expect(configDesdeEnv({ COINGECKO_API_KEY: CLAVE, COINGECKO_PLAN: "demo" })).toEqual({ plan: "demo", clave: CLAVE });
  expect(() => configDesdeEnv({ COINGECKO_PLAN: "pro" })).toThrow(ErrorConfig);
  expect(() => configDesdeEnv({ COINGECKO_API_KEY: CLAVE, COINGECKO_PLAN: "gold" })).toThrow(ErrorConfig);
});

test("exact price, missing coin is null", async () => {
  const f = falso(bien());
  const p = await new CoinGecko({ plan: "keyless" }, f.deps).precios(["bonk", "gone"]);
  expect(p.get("bonk")).toEqual({ usd: { mantisa: 193n, exponente: -8 }, actualizadoEn: 1796715556 });
  expect(p.get("gone")).toBeNull();
  expect(f.llamadas[0]!.url).toContain("precision=full");
});

test("one malformed coin does not poison the others", async () => {
  const f = falso(new Response('{"a":{"usd":null,"last_updated_at":1},"b":{"usd":2,"last_updated_at":1796715556}}'));
  const p = await new CoinGecko({ plan: "keyless" }, f.deps).precios(["a", "b"]);
  expect(p.get("a")).toBeNull();
  expect(p.get("b")!.usd).toEqual({ mantisa: 2n, exponente: 0 });
});

test("retries 429 (honouring Retry-After), 5xx and network errors", async () => {
  const f = falso(new Response("", { status: 429, headers: { "retry-after": "7" } }), new Response("", { status: 503 }), new TypeError("net"), bien());
  await new CoinGecko({ plan: "keyless" }, f.deps).precios(["bonk"]);
  expect(f.esperas).toEqual([7000, 4000, 8000]);
});

test("gives up after four attempts; does not retry 4xx", async () => {
  const f = falso(...Array.from({ length: 5 }, () => new Response("", { status: 500 })));
  await expect(new CoinGecko({ plan: "keyless" }, f.deps).precios(["bonk"])).rejects.toThrow("500");
  expect(f.llamadas.length).toBe(4);
  const g = falso(new Response('{"error_code":10012,"status":{"error_message":"limit of 1"}}', { status: 400 }));
  await expect(new CoinGecko({ plan: "keyless" }, g.deps).precios(["bonk"])).rejects.toThrow("limit of 1");
  expect(g.llamadas.length).toBe(1);
});

test("the key never reaches an error", async () => {
  const f = falso(new Response(`{"status":{"error_code":10010,"error_message":"bad key ${CLAVE}"}}`, { status: 400 }));
  const e = await new CoinGecko({ plan: "pro", clave: CLAVE }, f.deps).precios(["bonk"]).catch((x) => x);
  expect(e).toBeInstanceOf(ErrorCoinGecko);
  expect(Bun.inspect(e)).not.toContain(CLAVE);
  expect(e.message).toContain("10010");
  expect(Bun.inspect(new CoinGecko({ plan: "pro", clave: CLAVE }))).not.toContain(CLAVE);
});

test("reference is the median index of fresh perpetuals, or null", () => {
  const t = (index: string | null, oi: string, en = "1000", extra = {}) =>
    ({ rwa_id: "nvidia", contract_type: "perpetual", index, open_interest: oi, last_traded_at: en, ...extra });
  const lista = [t("134.1", "9"), t("134.3", "8"), t("134.0", "7"), t("999", "6", "1"), t(null, "5"), t("1", "99", "1000", { rwa_id: "other" })];
  const r = referenciaDeDerivados(lista, "nvidia", 1100);
  expect(aDecimal(r!.precio)).toBe("134.1");
  expect(r!.mercados).toBe(3);
  expect(referenciaDeDerivados(lista.slice(0, 2), "nvidia", 1100)).toBeNull();
});

test("liquidity and holders, shapes from the API reference examples", async () => {
  const f = falso(
    new Response('{"data":[{"type":"token","attributes":{"address":"M1","decimals":6,"total_reserve_in_usd":"1234567.89"}}]}'),
    new Response('{"data":{"type":"token","attributes":{"address":"M1","holders":{"count":9,"distribution_percentage":{"top_10":"35.5","11_20":"3"}}}}}'),
  );
  const cg = new CoinGecko({ plan: "demo", clave: CLAVE }, f.deps);
  expect((await cg.liquidez(["M1", "M2"])).get("M1")).toBe(1234567.89);
  expect(await cg.top10("M1")).toBe(35.5);
  expect(f.llamadas.map((l) => new URL(l.url).pathname)).toEqual(["/api/v3/onchain/networks/solana/tokens/multi/M1,M2", "/api/v3/onchain/networks/solana/tokens/M1/info"]);
});

test("liquidity asks 30 mints per call", async () => {
  const mints = Array.from({ length: 31 }, (_, i) => `M${i}`);
  const f = falso(new Response('{"data":[{"attributes":{"address":"M0","total_reserve_in_usd":"5"}}]}'), new Response('{"data":[{"attributes":{"address":"M30","total_reserve_in_usd":"7"}}]}'));
  const r = await new CoinGecko({ plan: "pro", clave: CLAVE }, f.deps).liquidez(mints);
  expect(f.llamadas.length).toBe(2);
  expect(f.llamadas[1]!.url).toContain("/multi/M30?");
  expect([r.get("M0"), r.get("M30")]).toEqual([5, 7]);
});

test("candidates: a category, the tokenized assets and their Solana tokens", async () => {
  const f = falso(
    new Response('[{"id":"bonk","symbol":"bonk","name":"Bonk","image":"https://img/bonk.png","market_cap":1}]'),
    new Response('[{"id":"nvidia","symbol":"nvda","name":"Nvidia","asset_type":"stock","image":"https://img/n.png"}]'),
    new Response('{"id":"nvidia","tokens":[{"id":"nvidia-bstocks","symbol":"nvdab","name":"B","platforms":{"binance-smart-chain":"0x1"},"issuer_details":{"id":"bstocks-ecosystem"}},{"id":"nvidia-xstock","symbol":"nvdax","name":"NVIDIA xStock","platforms":{"solana":"Xsc9"},"issuer_details":{"id":"xstocks-ecosystem","name":"xStocks"}}]}'),
  );
  const cg = new CoinGecko({ plan: "pro", clave: CLAVE }, f.deps);
  expect(await cg.categoria("solana-meme-coins", 40)).toEqual([{ id: "bonk", simbolo: "bonk", nombre: "Bonk", imagen: "https://img/bonk.png" }]);
  expect(f.llamadas[0]!.url).toContain("category=solana-meme-coins");
  expect(await cg.rwas(40)).toEqual([{ id: "nvidia", nombre: "Nvidia", clase: "stock", imagen: "https://img/n.png" }]);
  expect(await cg.tokensSolana("nvidia")).toEqual([{ id: "nvidia-xstock", simbolo: "nvdax", nombre: "NVIDIA xStock", mint: "Xsc9", emisor: "xstocks-ecosystem" }]);
  expect(new URL(f.llamadas[2]!.url).pathname).toBe("/api/v3/rwas/nvidia");
});
