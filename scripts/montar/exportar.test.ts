import { expect, test } from "bun:test";
import { exportarWeb } from "./exportar.ts";

test("the web's list: one entry per catalog asset, its test mint at each desk, the desks", () => {
  const catalogo = [
    { simbolo: "PENGU", id: "pudgy-penguins", tipo: "memecoin" as const, clase: "memecoin", nombreEn: "Pudgy Penguins", nombreEs: "Pudgy Penguins", mint: "M1", decimales: 6, token2022: false, expo: -15, logo: "https://img/p.png" },
    { simbolo: "CRCLx", id: "circle-xstock", rwaId: "circle-internet-group", tipo: "accion" as const, clase: "stock", nombreEn: "Circle (tokenized stock)", nombreEs: "Circle (acción tokenizada)", mint: "M2", decimales: 8, token2022: true, expo: -12, logo: null },
  ];
  const despliegues = {
    devnet: { machine: "A", mesa: "B", tokens: { tUSDC: { mint: "U1", mirrors: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }, tPENGU: { mint: "T1", mirrors: "M1" }, tCRCL: { mint: "T2", mirrors: "M2" } } },
    "devnet-multi": { machine: "C", mesa: "D", tokens: { tUSDC: { mint: "U2", mirrors: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }, tPENGU: { mint: "T1", mirrors: "M1" } } },
  };
  const r = exportarWeb(catalogo, despliegues);
  expect(r.assets[0]).toEqual({
    symbol: "PENGU", name: { en: "Pudgy Penguins", es: "Pudgy Penguins" }, kind: "memecoin", coingeckoId: "pudgy-penguins", rwaId: null,
    mainnetMint: "M1", decimals: 6, tokenProgram: "spl-token", logo: "https://img/p.png", testMint: { devnet: "T1", "devnet-multi": "T1" },
  });
  expect(r.assets[1]!.testMint).toEqual({ devnet: "T2" }); // not registered at the multiplier in this sample
  expect(r.assets[1]).toMatchObject({ kind: "stock", tokenProgram: "spl-token-2022", rwaId: "circle-internet-group" });
  expect(r.desks).toEqual({ devnet: { machine: "A", mesa: "B", usdcMint: "U1" }, "devnet-multi": { machine: "C", mesa: "D", usdcMint: "U2" } });
});
