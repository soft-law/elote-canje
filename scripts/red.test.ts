import { expect, test } from "bun:test";
import { DEVNET, MAINNET, clasificarRed, motivo } from "./red.ts";

const local = "http://127.0.0.1:8899";

test("devnet is known by its genesis hash, whatever the URL says", () => {
  expect(clasificarRed("https://api.devnet.solana.com", DEVNET, false)).toBe("devnet");
  expect(clasificarRed("https://rpc.example.com/abc", DEVNET, false)).toBe("devnet");
  expect(() => clasificarRed("https://api.devnet.solana.com", MAINNET, false)).toThrow("refused");
  expect(() => clasificarRed("https://api.testnet.solana.com", "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY", false)).toThrow("refused");
});

test("a local network needs the flag AND a loopback address, and is never mainnet", () => {
  expect(clasificarRed(local, "anything", true)).toBe("local");
  expect(clasificarRed("http://localhost:8899", DEVNET, true)).toBe("local"); // surfpool forking devnet answers devnet's hash
  expect(clasificarRed(local, DEVNET, false)).toBe("devnet"); // without the flag, devnet's rules apply to a fork too
  expect(() => clasificarRed(local, "anything", false)).toThrow("refused");
  expect(() => clasificarRed("https://api.devnet.solana.com", DEVNET, true)).toThrow("RED_LOCAL");
  expect(() => clasificarRed("https://127.0.0.1.example.com", DEVNET, true)).toThrow("RED_LOCAL");
  expect(() => clasificarRed(local, MAINNET, true)).toThrow("refused");
});

test("a refusal shows the program's own message, or the raw error", () => {
  const logs = ["Program log: AnchorError thrown in x.rs:1. Error Code: StalePrice. Error Number: 6025. Error Message: The asset has no fresh price."];
  expect(motivo({ x: 1n }, logs)).toBe("StalePrice: The asset has no fresh price");
  expect(motivo({ InstructionError: [0, { Custom: 1n }] }, ["Allocate: account Address already in use"])).toContain("already in use");
  expect(motivo("AccountNotFound", [])).toContain("AccountNotFound");
});

import { conReintentos } from "./red.ts";
test("a 429 from the RPC is waited out and repeated; other errors are not", async () => {
  let n = 0;
  const esperas: number[] = [];
  const base = (async () => {
    if (++n < 3) throw Object.assign(new Error("HTTP error (429): Too Many Requests"), { context: { statusCode: 429 } });
    return { ok: n };
  }) as never;
  expect((await conReintentos(base, async (ms) => void esperas.push(ms))({} as never)) as unknown).toEqual({ ok: 3 });
  expect(esperas).toEqual([1000, 2000]);
  let m = 0;
  const otro = (async () => { m++; throw new Error("HTTP error (500)"); }) as never;
  await expect(conReintentos(otro, async () => {})({} as never)).rejects.toThrow("500");
  expect(m).toBe(1);
});
