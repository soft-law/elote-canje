import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { getAddressDecoder, type Address } from "@solana/kit";
import { TAG_SUGERIDO, activoSugerido, candidatosFrescos, leerTiroAleatorio, tiradaIndexada } from "../src/index.ts";

const tiro = new Uint8Array(readFileSync(new URL("./fixtures/tiro-multi.bin", import.meta.url)));
/** A valid address whose 32 bytes are all `n`: their order is the order of `n`. */
const key = (n: number) => getAddressDecoder().decode(new Uint8Array(32).fill(n)) as Address;

test("the pull's randomness sits at bytes 139..171: the gacha's own pick roll reproduces its drawn tiers", async () => {
  const t = leerTiroAleatorio(tiro);
  assert.equal(Buffer.from(t.randomness).toString("hex"), "bc25cf0bb00f128a3561d867176a434754ca7ea0a39099cbc9e91c35b602377f");
  assert.deepEqual(t.snapshot, [800, 720, 400, 50, 20, 10]);
  assert.deepEqual(t.tiers, [3, 0, 0]);
  // draw_pack: tier = first i with (roll mod total) < cumulative weight, without replacement
  const copia = [...t.snapshot];
  const sacados: number[] = [];
  for (let i = 0; i < t.tiers.length; i++) {
    const total = BigInt(copia.reduce((s, w) => s + w, 0));
    const x = (await tiradaIndexada(t.randomness, "pick", i)) % total;
    let acc = 0n, tier = 0;
    while (x >= (acc += BigInt(copia[tier]!))) tier++;
    copia[tier]!--;
    sacados.push(tier);
  }
  assert.deepEqual(sacados, t.tiers);
});

const activo = (mirrors: Address, o: { price?: bigint; observedAt?: bigint; active?: boolean } = {}) => ({
  mint: key(250), mirrors,
  price: { price: o.price ?? 1n, observedAt: o.observedAt ?? 1_000n },
  limits: { maxAgeSecs: 3_600, active: o.active ?? true },
});

test("candidates: fresh price only, never USDC, ordered by the mainnet mint they mirror", () => {
  const a = activo(key(2)), b = activo(key(1)), viejo = activo(key(3), { observedAt: 999n }), cero = activo(key(4), { price: 0n }), usdc = { ...activo(key(5)), mint: key(200) };
  const r = candidatosFrescos([a, b, viejo, cero, usdc], { now: 1_000n + 3_600n, usdcMint: key(200) });
  assert.deepEqual(r.map((x) => x.mirrors), [key(1), key(2)]);
});

test("the suggested asset: sha256(randomness ‖ tag ‖ index) mod the number of candidates, as the gacha draws", async () => {
  const t = leerTiroAleatorio(tiro);
  const cands = [12, 13, 14, 15, 16, 17, 18].map((n) => activo(key(n)));
  const elegidos = await Promise.all([0, 1, 2].map((i) => activoSugerido(t.randomness, i, cands)));
  for (const [i, e] of elegidos.entries()) {
    const k = Number((await tiradaIndexada(t.randomness, TAG_SUGERIDO, i)) % 7n);
    assert.equal(e, cands[k]);
  }
  // order of the input does not matter
  assert.equal(await activoSugerido(t.randomness, 1, [...cands].reverse()), elegidos[1]);
  assert.equal(await activoSugerido(t.randomness, 0, []), null);
  assert.notEqual(TAG_SUGERIDO, "pick");
  assert.notEqual(TAG_SUGERIDO, "reroll");
});

test("an index of the pack goes in as one byte, like the gacha's", async () => {
  await assert.rejects(activoSugerido(new Uint8Array(32), 5, [activo(key(12))]), /index/);
  await assert.rejects(activoSugerido(new Uint8Array(31), 0, [activo(key(12))]), /32/);
});
