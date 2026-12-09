import { expect, test } from "bun:test";
import type { Address } from "@solana/kit";
import { mintsDeLaMesa } from "./mesa.ts";

const a = (s: string) => s as Address;

test("the tiers' tokens first, in tier order, then the exchange-only ones; never USDC, never twice", () => {
  const tiers = [a("BONK"), a("WIF"), a("BONK"), a("NVDA")];
  const registrados = [a("USDC"), a("TSLA"), a("NVDA"), a("GOLD"), a("WIF"), a("SPY")];
  expect(mintsDeLaMesa(tiers, registrados, a("USDC")) as string[]).toEqual(["BONK", "WIF", "NVDA", "GOLD", "SPY", "TSLA"]);
});

test("a desk with nothing beyond its tiers reads as before", () => {
  expect(mintsDeLaMesa([a("BONK"), a("WIF"), a("NVDA")], [a("USDC"), a("BONK"), a("WIF"), a("NVDA")], a("USDC")) as string[]).toEqual(["BONK", "WIF", "NVDA"]);
});
