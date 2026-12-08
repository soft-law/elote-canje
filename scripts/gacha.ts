/**
 * The gacha program, called from outside: instructions and accounts laid out from its public IDL. The gacha is
 * GPL-3.0 and this repo is MIT, so none of its code or generated client is here.
 */
import {
  AccountRole, address, addEncoderSizePrefix, getAddressDecoder, getAddressEncoder, getProgramDerivedAddress, getU32Encoder, getU64Encoder, getUtf8Encoder,
  type Address, type Instruction, type ReadonlyUint8Array, type TransactionSigner,
} from "@solana/kit";
import { GACHA_PROGRAM, findCollection, findVoucher } from "../client/src/index.ts";

export const CORE = address("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
const SYSTEM = address("11111111111111111111111111111111");
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const VRF = address("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
/** MagicBlock's VRF queue of the base layer. */
const COLA = address("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh");
const SLOT_HASHES = address("SysvarS1otHashes111111111111111111111111111");
export const RESPIN_SECS = 130n;

const dir = getAddressEncoder();
const u32 = getU32Encoder();
const u64 = getU64Encoder();
const texto = addEncoderSizePrefix(getUtf8Encoder(), u32);
const pda = async (...seeds: (string | ReadonlyUint8Array)[]) =>
  (await getProgramDerivedAddress({ programAddress: GACHA_PROGRAM, seeds: seeds as Uint8Array[] }))[0];

export const findMachine = (authority: Address, id: number) => pda("machine", dir.encode(authority), u32.encode(id));
export const findJugador = (machine: Address, player: Address) => pda("player", dir.encode(machine), dir.encode(player));
export const findTiro = (machine: Address, player: Address, nonce: bigint) => pda("pull", dir.encode(machine), dir.encode(player), u64.encode(nonce));

const w = (a: Address) => ({ address: a, role: AccountRole.WRITABLE });
const r = (a: Address) => ({ address: a, role: AccountRole.READONLY });
const s = (signer: TransactionSigner) => ({ address: signer.address, role: AccountRole.WRITABLE_SIGNER, signer });
function ix(disc: number[], accounts: Instruction["accounts"], ...datos: ReadonlyUint8Array[]): Instruction {
  return { programAddress: GACHA_PROGRAM, accounts, data: new Uint8Array([...disc, ...datos.flatMap((d) => [...d])]) };
}

// ---------- admin ----------

export async function initMachine(authority: TransactionSigner, a: {
  id: number; seller: Address; usdcMint: Address; priceLamports: bigint; priceUsdc: bigint; erValidator: Address; name: string; uri: string;
}): Promise<Instruction> {
  const machine = await findMachine(authority.address, a.id);
  return ix(
    [154, 139, 175, 13, 145, 116, 217, 54],
    [s(authority), w(machine), w(await findCollection(machine)), r(await pda("authority")), r(CORE), r(SYSTEM)],
    u32.encode(a.id), dir.encode(a.seller), dir.encode(a.usdcMint), u64.encode(a.priceLamports), u64.encode(a.priceUsdc),
    dir.encode(a.erValidator), texto.encode(a.name), texto.encode(a.uri),
  );
}
export type Nivel = { cap: number; name: string; uri: string };
export const setTiers = (authority: TransactionSigner, machine: Address, tiers: Nivel[]) =>
  ix(
    [170, 131, 109, 175, 156, 214, 177, 121], [s(authority), w(machine)],
    new Uint8Array([0]), u32.encode(tiers.length), ...tiers.flatMap((t) => [u32.encode(t.cap), texto.encode(t.name), texto.encode(t.uri)]),
  );
export const setPrices = (authority: TransactionSigner, machine: Address, lamports: bigint, usdc: bigint) =>
  ix([155, 1, 215, 185, 100, 8, 177, 186], [s(authority), w(machine)], u64.encode(lamports), u64.encode(usdc));
export const open = (authority: TransactionSigner, machine: Address) => ix([228, 220, 155, 71, 199, 189, 60, 45], [s(authority), w(machine)]);

// ---------- player ----------

/** `count` pulls (1, 3 or 5) paid in the machine's USDC. `maxTotal`: the price the player saw. */
export async function buyPull(player: TransactionSigner, machine: Address, m: Machine, nonce: bigint, count: number, cuentas: { jugador: Address; vendedor: Address }) {
  return ix(
    [134, 171, 16, 12, 172, 154, 134, 164],
    [
      s(player), w(machine), w(await findJugador(machine, player.address)), w(await findTiro(machine, player.address, nonce)), w(m.seller), r(SYSTEM),
      w(cuentas.jugador), w(cuentas.vendedor), r(m.usdcMint), r(TOKEN),
    ],
    new Uint8Array([1, count]), u64.encode(m.priceUsdc * BigInt(count)), // 1: pay in USDC
  );
}
/** Asks MagicBlock's oracle for the draw, on the base layer. `otraVez`: 130 s after a request with no answer. */
export async function spin(player: TransactionSigner, pull: Address, otraVez = false) {
  return ix(otraVez ? [244, 16, 66, 119, 230, 221, 206, 232] : [87, 64, 120, 10, 25, 224, 122, 93], [
    s(player), w(pull), w(COLA), r(GACHA_PROGRAM), // no session token
    r(await pda("identity")), r(VRF), r(SLOT_HASHES), r(SYSTEM),
  ]);
}
/** Mints prize `index` of a fulfilled pull. They go in order. */
export async function claim(player: TransactionSigner, machine: Address, pull: Address, index: number) {
  return ix([62, 198, 214, 193, 213, 159, 108, 210], [
    s(player), w(player.address), w(machine), w(await findJugador(machine, player.address)), w(pull), w(await findVoucher(pull, index)),
    w(await findCollection(machine)), r(await pda("authority")), r(CORE), r(SYSTEM),
  ]);
}

// ---------- accounts ----------

const vista = (d: ReadonlyUint8Array) => new DataView(d.buffer as ArrayBuffer, d.byteOffset, d.byteLength);
const clave = (d: ReadonlyUint8Array, at: number) => getAddressDecoder().decode(d, at);
const cadena = (d: ReadonlyUint8Array, at: number, n: number) => new TextDecoder().decode(d.slice(at, at + n)).replace(/\0+$/, "");
function exigir(d: ReadonlyUint8Array, largo: number, disc: number[], que: string) {
  if (d.length !== largo || disc.some((b, i) => d[i] !== b)) throw new Error(`not a ${que} of the gacha`);
}

export type Machine = {
  authority: Address; seller: Address; collection: Address; priceLamports: bigint; usdcMint: Address; priceUsdc: bigint;
  status: "draft" | "open" | "closed"; tiers: (Nivel & { assigned: number })[];
};
export function leerMachine(d: ReadonlyUint8Array): Machine {
  exigir(d, 1207, [25, 102, 22, 13, 58, 243, 138, 79], "machine");
  const v = vista(d);
  return {
    authority: clave(d, 8), seller: clave(d, 40), collection: clave(d, 72), priceLamports: v.getBigUint64(104, true), usdcMint: clave(d, 112),
    priceUsdc: v.getBigUint64(144, true), status: (["draft", "open", "closed"] as const)[d[152]!]!,
    tiers: Array.from({ length: d[189]! }, (_, i) => 194 + i * 168).map((at) => ({
      cap: v.getUint32(at, true), assigned: v.getUint32(at + 4, true), name: cadena(d, at + 8, 32), uri: cadena(d, at + 40, 128),
    })),
  };
}

export type Tiro = { player: Address; status: "paid" | "requested" | "fulfilled" | "claimed"; requestedAt: bigint; fulfilledAt: bigint; count: number; claimed: number; tiers: number[] };
export function leerTiro(d: ReadonlyUint8Array): Tiro {
  exigir(d, 200, [65, 19, 46, 7, 253, 230, 71, 243], "pull");
  const v = vista(d);
  return {
    player: clave(d, 40), status: (["paid", "requested", "fulfilled", "claimed"] as const)[d[80]!]!, requestedAt: v.getBigInt64(123, true),
    fulfilledAt: v.getBigInt64(131, true), count: d[171]!, claimed: d[172]!, tiers: [...d.slice(173, 173 + d[171]!)],
  };
}
export function leerJugador(d: ReadonlyUint8Array): { nextNonce: bigint; vivo: boolean } {
  return { nextNonce: vista(d).getBigUint64(8, true), vivo: d[16] === 1 };
}
