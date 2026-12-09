/**
 * Machine #4, every number in one place. Before opening: change a number, then run
 * `montar mesa --recotizar` and `montar fondear` again. After opening, tiers, rates and window are frozen.
 */
import catalogo from "../precios/catalogo.json";
import { fichaDe, type ActivoCatalogo } from "../precios/catalogo.ts";

const USDC = 1_000_000n;

/** Until the art is approved. Same length as a real Pinata URI, so the rent figures hold. */
export const URI_PENDIENTE = "https://gateway.pinata.cloud/ipfs/PENDIENTE-00000000000000000000000000000000000000000000000";

export type Premio = { nombre: string; uri: string; piezas: number; valor: bigint; vale?: string };
export type Ficha = {
  semilla: string; nombre: string; simbolo: string; imita: string; decimales: number; token2022?: boolean;
  /** What vouchers and `cambiar` pay with. Absent for USDC. */
  precio?: { activo: string; maxJumpBps: number; minBps: bigint; maxBps: bigint; libreUsd: bigint };
};

/** The seven tokens machine #4 opened with. Their seeds give their mints: never change them. */
const SIETE: Ficha[] = [
  { semilla: "elote-m4-usdc", nombre: "Test USDC, no value", simbolo: "tUSDC", imita: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimales: 6 },
  {
    semilla: "elote-m4-bonk", nombre: "Test BONK, no value", simbolo: "tBONK", imita: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimales: 5,
    precio: { activo: "BONK", maxJumpBps: 3_000, minBps: 6_000n, maxBps: 16_700n, libreUsd: 100_000n * USDC },
  },
  {
    semilla: "elote-m4-wif", nombre: "Test WIF, no value", simbolo: "tWIF", imita: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimales: 6,
    precio: { activo: "WIF", maxJumpBps: 3_000, minBps: 6_000n, maxBps: 16_700n, libreUsd: 100_000n * USDC },
  },
  {
    semilla: "elote-m4-nvda", nombre: "Test NVIDIA, no value", simbolo: "tNVDA", imita: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", decimales: 8, token2022: true,
    precio: { activo: "NVDAx", maxJumpBps: 1_500, minBps: 8_000n, maxBps: 12_500n, libreUsd: 100_000n * USDC },
  },
// For `cambiar` only: no tier pays them. Registered on the armed desk (registrar_activo does not need a draft),
// so the machine's prizes, odds and reserve do not change. Bounds as for NVIDIA; gold and the index move less.
  {
    semilla: "elote-m4-xaut", nombre: "Test Gold, no value", simbolo: "tXAUT", imita: "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P", decimales: 6,
    precio: { activo: "XAUt0", maxJumpBps: 1_500, minBps: 8_000n, maxBps: 12_500n, libreUsd: 100_000n * USDC },
  },
  {
    semilla: "elote-m4-spy", nombre: "Test S&P 500, no value", simbolo: "tSPY", imita: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", decimales: 8, token2022: true,
    precio: { activo: "SPYx", maxJumpBps: 1_500, minBps: 8_000n, maxBps: 12_500n, libreUsd: 100_000n * USDC },
  },
  {
    semilla: "elote-m4-tsla", nombre: "Test Tesla, no value", simbolo: "tTSLA", imita: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", decimales: 8, token2022: true,
    precio: { activo: "TSLAx", maxJumpBps: 1_500, minBps: 8_000n, maxBps: 12_500n, libreUsd: 100_000n * USDC },
  },
];

export const MAQUINA = {
  id: 4,
  coleccion: "Elote, máquina 4 (devnet, prueba)",
  coleccionUri: "https://gateway.pinata.cloud/ipfs/bafkreieuwnulss2hxltkqfnucltgrj2hof7noaunaxwquu3cqfmeb6v4l4",
  precioUsdc: 15n * USDC,
  precioLamports: 0n, // 0: SOL is not accepted
  /** MagicBlock's devnet-as validator, for a screen that spins in the rollup. These scripts use the base layer. */
  validador: "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57",

  /** Odds are the remaining pieces, so a large machine keeps them and cannot run out during judging. */
  multiplicarPiezas: 100,
  premios: [
    { nombre: "Vale de BONK (prueba)", piezas: 40, valor: 5n * USDC, vale: "bonk", uri: "https://gateway.pinata.cloud/ipfs/bafkreicq76e75qer7qyvf477klfjl4r7bp5lvg5h4pbavwyo3fkokfb3ta" },
    { nombre: "Vale de WIF (prueba)", piezas: 25, valor: 8n * USDC, vale: "wif", uri: "https://gateway.pinata.cloud/ipfs/bafkreicudwhpxhqn2xv4pljeayudnhnz6zktckh5rmbdppcuqtcobz5bb4" },
    { nombre: "Tequila blanco", piezas: 15, valor: 15n * USDC, uri: "https://gateway.pinata.cloud/ipfs/bafkreieg52v27vz3bnnv5rqxosy7ysd75qxtk4jv3deaqnkjjaxsqsdzgy" },
    { nombre: "Mezcal espadín", piezas: 10, valor: 25n * USDC, uri: "https://gateway.pinata.cloud/ipfs/bafkreicxqfakvkymlzfx6tq2pci5dv5nqe3iefqzxfl6p7pwfhvoslop6m" },
    { nombre: "Vale de NVIDIA (prueba)", piezas: 6, valor: 40n * USDC, vale: "nvda", uri: "https://gateway.pinata.cloud/ipfs/bafkreidulwaeermh5dtfznc54vrq5jtrfg6vcl3q34agtphdu2rlpve6ly" },
    { nombre: "Tequila extra añejo", piezas: 3, valor: 75n * USDC, uri: "https://gateway.pinata.cloud/ipfs/bafkreifxuxna6o5gc62zywixngjoxezixslypr2zcm554mk4x2eqobxqha" },
  ] as Premio[],

  terminos: { venderBps: 8_500, cambiarBps: 8_800, windowSecs: 30 * 86_400 },
  edadMaxPrecioSecs: 3_600,
  /** Test USDC to mint into the vault beyond the reserve, for points. 0: machine #4 backs points from the authority's balance. */
  usdcLibre: 0n as bigint,
  /** Enough for about 10,000 price posts: six tokens every 10 minutes for about 11 days. */
  solAlimentador: 50_000_000n,

  /**
   * The mints. Their addresses derive from the authority and `semilla`, so there is no key to store.
   *
   * Bounds (`minBps`, `maxBps`, of the price when registered). A leaked feeder key can walk the price down to
   * the minimum, where `cambiar` overpays by 1/minBps: 1.67x for a memecoin, 1.25x for the stock. Tighter bounds
   * would stop `cambiar` on a real move. These are about 2.5 standard deviations over the two weeks of judging,
   * taking 100% yearly volatility for the memecoins and 45% for NVIDIA. Past them, `montar mesa --recotizar`.
   *
   * Free inventory (`libreUsd`): DEVNET ONLY at this size. The tokens cost nothing, the faucet can be farmed with
   * many wallets, and an empty inventory would stop `cambiar` during judging. On mainnet it must be small: it is
   * the most a leaked feeder key can take. `montar fondear` refills it.
   */
  /** Machine #4's seven, then one per asset of the catalog (precios/catalogo.json), each a test mint shared by every desk. */
  fichas: [...SIETE, ...(catalogo.activos as ActivoCatalogo[]).filter((a) => !SIETE.some((f) => f.imita === a.mint)).map(fichaDe)],
};
