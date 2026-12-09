import assert from "node:assert/strict";
import { test } from "node:test";
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createNoopSigner,
  createTransactionMessage,
  getTransactionEncoder,
  lamports,
  pipe,
  setTransactionMessageConfig,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from "@solana/kit";
import { acreditar, cambiar, cobrar, comprarBoost, cotizar, dentroDeBanda, multiplicador, puntosDe, tirarConPuntos, USDC_POR_PUNTO, vender } from "../src/index.ts";

const key = (c: string) => address(c.repeat(43) + "1");
const owner = createNoopSigner(key("4"));
const voucher = { owner, machine: key("5"), pull: key("6"), index: 0 };
const usdc = { mint: key("7"), tokenProgram: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") };
const stock = { mint: key("8"), tokenProgram: address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb") };
const lifetime = { blockhash: key("9") as string as Blockhash, lastValidBlockHeight: 1n };

function v0(ixs: Instruction[]) {
  const budget = [getSetComputeUnitLimitInstruction({ units: 100_000 }), getSetComputeUnitPriceInstruction({ microLamports: 1_000n })];
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => appendTransactionMessageInstructions([...budget, ...ixs], m),
  );
  return getTransactionEncoder().encode(compileTransaction(message)).length;
}
function v1(ixs: Instruction[]) {
  const message = pipe(
    createTransactionMessage({ version: 1 }),
    (m) => setTransactionMessageFeePayerSigner(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(lifetime, m),
    (m) => setTransactionMessageConfig({ computeUnitLimit: 100_000, loadedAccountsDataSizeLimit: 4_000_000, priorityFeeLamports: lamports(100n) }, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  return getTransactionEncoder().encode(compileTransaction(message)).length;
}

test("every exit, with its token account, fits v0 without a lookup table, and v1", async () => {
  const exits = {
    cobrar: await cobrar(voucher, stock),
    vender: await vender(voucher, usdc, 1n),
    cambiar: await cambiar(voucher, stock, usdc.mint, 1n),
  };
  for (const [name, ixs] of Object.entries(exits)) {
    const size = { v0: v0(ixs), v1: v1(ixs) };
    console.log(`${name}: v0 ${size.v0} bytes, v1 ${size.v1} bytes`);
    assert.ok(size.v0 <= 1_232 && size.v1 <= 4_096);
  }
});

// The same numbers as the program's tests (src/price.rs, tests/exits.rs).
test("the quote is the program's", () => {
  const at = (price: bigint, expo: number, decimals: number) => ({ expo, decimals, price: { price } as never });
  assert.equal(cotizar(25_000_000n, 8_800, at(1_900_000n, -12, 5)), 1_157_894_736_842n);
  assert.equal(cotizar(25_000_000n, 8_800, at(1_900_123_456n, -15, 5)), 1_157_819_505_386n);
  assert.equal(cotizar(25_000_000n, 8_800, at(412_370_000_000_000n, -12, 8)), 5_335_014n);
  assert.equal(cotizar(3_000_000n, 10_000, at(2n, 0, 0)), 1n);
  assert.throws(() => cotizar(1n, 1, at(0n, 0, 0)));
});

test("the band widens by the hour", () => {
  const activo = { price: { price: 900n }, anchorPrice: 1_000n, anchorAt: 0n, limits: { maxJumpBps: 3_000 } } as never;
  for (const [now, top] of [[0n, 1_300n], [7_199n, 1_300n], [7_200n, 1_600n]] as const) {
    assert.ok(dentroDeBanda(activo, top, now) && !dentroDeBanda(activo, top + 1n, now));
  }
});

test("the multiplier in force, read from the mint", () => {
  assert.deepEqual(multiplicador(new Uint8Array(82), 0n), { value: 1, bits: 0x3ff0000000000000n });
  const mint = new Uint8Array(166 + 4 + 33 + 4 + 56);
  const d = new DataView(mint.buffer);
  d.setUint16(166, 26, true); // Pausable first
  d.setUint16(168, 33, true);
  d.setUint16(203, 25, true);
  d.setUint16(205, 56, true);
  d.setFloat64(239, 1.25, true);
  d.setBigInt64(247, 100n, true);
  d.setFloat64(255, 10, true);
  assert.equal(multiplicador(mint, 99n).value, 1.25);
  assert.equal(multiplicador(mint, 100n).value, 10);
});

test("points: a swap with its credit, a pack paid with points and the boost fit v0 and v1", async () => {
  const credit = await acreditar(owner, voucher.machine, key("A"), owner.address, usdc.mint);
  const txs = {
    "vender + acreditar": [...(await vender(voucher, usdc, 1n)), credit],
    "cambiar + acreditar": [...(await cambiar(voucher, stock, usdc.mint, 1n)), credit],
    "tirar_con_puntos": await tirarConPuntos(owner, voucher.machine, { usdcMint: usdc.mint, seller: key("B") }, 0n, 1),
    "comprar_boost": [await comprarBoost(owner, voucher.machine, usdc.mint)],
  };
  for (const [name, ixs] of Object.entries(txs)) {
    const size = { v0: v0(ixs), v1: v1(ixs) };
    console.log(`${name}: v0 ${size.v0} bytes, v1 ${size.v1} bytes`);
    assert.ok(size.v0 <= 1_232 && size.v1 <= 4_096);
  }
});

// The same numbers as the program's tests (tests/puntos.rs, the_points_formula).
test("the points are the program's", () => {
  assert.equal(puntosDe(25_000_000n, 8_500, 500, USDC_POR_PUNTO), 25n);
  assert.equal(puntosDe(75_000_000n, 8_500, 500, USDC_POR_PUNTO, true), 150n);
  assert.equal(puntosDe(15_000_000n, 8_800, 400, USDC_POR_PUNTO, true), 24n);
  assert.equal(puntosDe(25_000_000n, 8_500, 10_000, USDC_POR_PUNTO, true), 500n);
  assert.equal(puntosDe(25_000_000n, 8_500, 700, USDC_POR_PUNTO, true), 50n);
  assert.equal(puntosDe(49_999n, 8_500, 10_000, USDC_POR_PUNTO), 0n);
});
