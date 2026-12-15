/**
 * The multiplier machine: every prize is a VALUE voucher (the desk's `Physical { value }`) worth a multiple of the
 * ticket, so the gacha's verifiable draw picks the multiple. The player sells it for test USDC or exchanges it for
 * any token registered at the desk. Chosen with MONTAJE=multi (MONTAJE=multi-prueba for the small trial;
 * multi-5 and multi-50 for the other tickets, set up only once the first works).
 *
 * Its own test USDC mint, like machine #4 and its trial: `armar` reserves 95% of every voucher in test USDC, and only
 * the mint's authority can create that much. `montar fondear` mints the reserve plus `usdcLibre` (the points'
 * backing) into the vault while the authority still holds the mint; `abrir` then hands the mint to the faucet. So a
 * player holds a separate test-USDC balance for this machine. The exchange tokens are machine #4's own test mints:
 * the desk's `Activo` is per desk, and only USDC must differ.
 *
 * The fair's three (MONTAJE=feria-5, feria-15, feria-50) share ONE test USDC, so a player claims once at the faucet
 * and plays any of them. The mint goes to the faucet with the first `abrir`, for good: `fondear` all three first
 * (`abrir` refuses until the sisters' vaults hold their reserve).
 *
 * Players never see a machine number: the id is internal (the gacha's seed).
 */
import type { ConfigPuntosArgs } from "../../client/src/index.ts";
import { MAQUINA, type Premio } from "./maquina4.ts";

type Maquina = typeof MAQUINA;
const USDC = 1_000_000n;
const IPFS = "https://gateway.pinata.cloud/ipfs/";

/** The art: one card per multiple (no amount on it, so every ticket shares it). arte/multi/metadata/cids.txt */
const NIVELES = [
  { nombre: "Vale ×0.7", decimas: 7n, piezas: 80, uri: `${IPFS}bafkreib6e62zb7xgjtd2au22q4refnvasqa5ivh5uovjmrvl5zbph3lhoa` },
  { nombre: "Vale ×1", decimas: 10n, piezas: 72, uri: `${IPFS}bafkreidpbcbdbd3aej4lj66feolrct3mcyppidgb5jhrontt2iulqquxpe` },
  { nombre: "Vale ×1.3", decimas: 13n, piezas: 40, uri: `${IPFS}bafkreibrxrwpxxqe4k2nrljragxqkeiurzz6udq2xubesfh7kk2mhsijqm` },
  { nombre: "Vale ×2", decimas: 20n, piezas: 5, uri: `${IPFS}bafkreiessk72mye4epq3whyaurwrvy5d53eyzvhymuxqupyp25lrfargsu` },
  { nombre: "Vale ×2.5", decimas: 25n, piezas: 2, uri: `${IPFS}bafkreib2p6bh65v3uhy5ih5ztr64vdnblqi757c6hh6pqogviedii77p4i` },
  { nombre: "Vale ×3", decimas: 30n, piezas: 1, uri: `${IPFS}bafkreidf3banx2yxdll2txvphyxleguqnm46y6ndigguyum7uceu4jndry` },
];
const COLECCION = `${IPFS}bafkreic5rs2b57rk6la4qbc5mxkaamvylnjernm3gmdpty3zos4inhstq4`;

function maquina(id: number, ticket: bigint, usdc: string, multiplicarPiezas: number, usdcLibre: bigint, coleccion: string): Maquina {
  return {
    ...MAQUINA,
    id,
    coleccion,
    coleccionUri: COLECCION,
    precioUsdc: ticket,
    multiplicarPiezas,
    premios: NIVELES.map((n): Premio => ({ nombre: n.nombre, piezas: n.piezas, valor: (ticket * n.decimas) / 10n, uri: n.uri })),
    // Approved by the owner for this desk only (machine #4 keeps 85 / 88).
    terminos: { venderBps: 9_500, cambiarBps: 9_700, windowSecs: 30 * 86_400 },
    usdcLibre,
    solAlimentador: 20_000_000n,
    fichas: [
      { semilla: usdc, nombre: "Test USDC, no value", simbolo: "tUSDC", imita: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimales: 6 },
      ...MAQUINA.fichas.filter((f) => f.precio),
    ],
  };
}

/** 200 pieces x 10: 2,000 pulls. Reserve 28,215 test USDC, plus 3,000 for the points budget. */
export const MULTI = maquina(5, 15n * USDC, "elote-mx-usdc", 10, 3_000n * USDC, "Elote · Multiplicador");
export const MULTI_PRUEBA = maquina(105, 15n * USDC, "elote-mx-ensayo-usdc", 1, 300n * USDC, "Elote · Multiplicador, ensayo");
export const MULTI_5 = maquina(6, 5n * USDC, "elote-mx5-usdc", 10, 1_000n * USDC, "Elote · Multiplicador chico");
export const MULTI_50 = maquina(7, 50n * USDC, "elote-mx50-usdc", 10, 10_000n * USDC, "Elote · Multiplicador grande");

const FERIA_USDC = "elote-feria-usdc";
export const FERIA_5 = maquina(8, 5n * USDC, FERIA_USDC, 10, 1_000n * USDC, "Elote · Multiplicador chico");
export const FERIA_15 = maquina(9, 15n * USDC, FERIA_USDC, 10, 3_000n * USDC, "Elote · Multiplicador");
export const FERIA_50 = maquina(10, 50n * USDC, FERIA_USDC, 10, 10_000n * USDC, "Elote · Multiplicador grande");
/**
 * Machine #4's mix of products and token vouchers on the fair's shared test USDC (MONTAJE=feria-mixta), so a player
 * holds one test USDC for everything. The faucet already holds that mint, so `montar fondear` deposits its reserve
 * from the authority's own balance instead of minting it. 990 pieces, not 9,900: the reserve is 5,950 test USDC,
 * within what the authority kept.
 */
export const FERIA_MIXTA: Maquina = {
  ...MAQUINA,
  id: 11,
  coleccion: "Elote · Mixta",
  multiplicarPiezas: 10,
  fichas: MAQUINA.fichas.map((f) => (f.precio ? f : { ...f, semilla: FERIA_USDC })),
};
/** The machines that share a test USDC with `m` (itself left out). */
export const hermanas = (m: Maquina): Maquina[] => {
  const usdc = (x: Maquina) => x.fichas.find((f) => !f.precio)!.semilla;
  return [FERIA_5, FERIA_15, FERIA_50].filter((x) => x.id !== m.id && usdc(x) === usdc(m));
};

/**
 * Points on this desk: at most a third of the spread the desk keeps (the owner's rule), so 166 bps of the value
 * when sold (spread 5%) and 100 when exchanged (spread 3%): 0.33 and 0.2 points per USDC. A point is 0.05 USDC,
 * as on machine #4; a pull costs the ticket in points. The boost doubles within 2/3 of the spread (the program's cap).
 */
export function PUNTOS_MULTI(m: Maquina): { config: ConfigPuntosArgs; usdcPorPunto: bigint } {
  const usdcPorPunto = 50_000n;
  const tercio = (bps: number) => Math.floor((10_000 - bps) / 3);
  return {
    usdcPorPunto,
    config: {
      venderBps: tercio(m.terminos.venderBps), cambiarBps: tercio(m.terminos.cambiarBps), puntosPorTiro: m.precioUsdc / usdcPorPunto,
      costoBoost: 10n, topeRespaldo: m.usdcLibre, activo: true,
    },
  };
}

/** Per pull, in USDC base units: the face value expected, and what selling or exchanging all of it returns. */
export function retorno(m: Maquina) {
  const piezas = BigInt(m.premios.reduce((s, p) => s + p.piezas, 0));
  const valorEsperado = m.premios.reduce((s, p) => s + p.valor * BigInt(p.piezas), 0n) / piezas;
  const vendiendo = (valorEsperado * BigInt(m.terminos.venderBps)) / 10_000n;
  const cambiando = (valorEsperado * BigInt(m.terminos.cambiarBps)) / 10_000n;
  return { valorEsperado, vendiendo, cambiando, margenVendiendo: m.precioUsdc - vendiendo, margenCambiando: m.precioUsdc - cambiando };
}
