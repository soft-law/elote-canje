/**
 * A small devnet trial of machine #4, to try the real VRF, the rollup and Metaplex Core before its art is approved.
 * Chosen with MONTAJE=prueba. Same prizes and rules, 99 pieces. Its own mints: the trial hands its test USDC to the
 * faucet, after which nobody could mint machine #4's reserve.
 *
 * The images are machine #3's approved ones. It has none for a token voucher, so those show its silver coin.
 */
import { MAQUINA } from "./maquina4.ts";

const IPFS = "https://gateway.pinata.cloud/ipfs/";
const MONEDA = `${IPFS}bafkreidcfqelr7snvnmxnya45u7fznb4dk7emkpu6ugmngdwurn43ikcxu`;
const BLANCO = `${IPFS}bafkreiawmkysthrsuugj6ipih7zfb3dhv6urlk2zqkfgzy6ucsaulqiwny`;
const URIS = [
  MONEDA, MONEDA, BLANCO,
  `${IPFS}bafkreigltmqsse3xj56dhu7k6zk5ewywy6dpdzajba4fahts6c6phvwmg4`, // mezcal espadín
  MONEDA,
  `${IPFS}bafkreiap5bgmu3nfcxn6pndi4q6fru2ya4tqlxixlc6ucgzhkwnwr4lnzy`, // tequila extra añejo
];

export const PRUEBA: typeof MAQUINA = {
  ...MAQUINA,
  id: 104,
  coleccion: "Elote, ensayo de la máquina 4",
  coleccionUri: BLANCO,
  multiplicarPiezas: 1,
  solAlimentador: 10_000_000n,
  premios: MAQUINA.premios.map((p, i) => ({ ...p, uri: URIS[i]! })),
  fichas: MAQUINA.fichas.map((f) => ({ ...f, semilla: f.semilla.replace("elote-m4-", "elote-ensayo-") })),
};
