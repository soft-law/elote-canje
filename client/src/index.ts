/**
 * The desk's client: the generated code, plus what the web and the price feeder share. Everything
 * here returns instructions or numbers; the caller chooses the transaction version.
 */
import {
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
} from "@solana-program/token";
import {
  AccountRole,
  address,
  fetchEncodedAccounts,
  getAddressEncoder,
  getProgramDerivedAddress,
  getU64Encoder,
  type Address,
  type GetMultipleAccountsApi,
  type Instruction,
  type Rpc,
  type TransactionSigner,
} from "@solana/kit";
import {
  decodeActivo,
  findActivoPda,
  findMesaPda,
  findVaultPda,
  findAcreditadoPda,
  findPuntosMesaPda,
  findPuntosPda,
  findReciboPda,
  getAcreditarInstruction,
  getArmarInstruction,
  getComprarBoostInstruction,
  getInitPuntosInstruction,
  getTirarConPuntosInstruction,
  getCambiarInstructionAsync,
  getCobrarInstructionAsync,
  getGrifoInstructionAsync,
  getPostPriceInstruction,
  getVenderInstructionAsync,
  type Activo,
  type ConfigPuntosArgs,
  type PriceArgs,
} from "./generated";

export * from "./generated";

export const GACHA_PROGRAM = address("2LVXXXxVUMQPnewQGKpNDb3dRRfhVdbSmhYwNppfuAis");
const MPL_CORE_PROGRAM = address("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BAND_PERIOD_SECS = 3_600n;

const gachaPda = async (...seeds: (string | Uint8Array | ReturnType<ReturnType<typeof getAddressEncoder>["encode"]>)[]) =>
  (await getProgramDerivedAddress({ programAddress: GACHA_PROGRAM, seeds }))[0];
/** The Core asset of prize `index` of a pull. */
export const findVoucher = (pull: Address, index: number) =>
  gachaPda("asset", getAddressEncoder().encode(pull), new Uint8Array([index]));
export const findCollection = (machine: Address) => gachaPda("collection", getAddressEncoder().encode(machine));

// ---------- exits ----------

/** A token and the program that owns its mint: read it from the mint account, never assume it. */
export type Token = { mint: Address; tokenProgram: Address };
export type Voucher = { owner: TransactionSigner; machine: Address; pull: Address; index: number };

async function exitAccounts({ owner, machine, pull, index }: Voucher, { mint, tokenProgram }: Token) {
  const [mesa] = await findMesaPda({ machine });
  const [activo] = await findActivoPda({ mesa, mint });
  const [[vault], [destination], asset, collection] = await Promise.all([
    findVaultPda({ activo }),
    findAssociatedTokenPda({ owner: owner.address, mint, tokenProgram }),
    findVoucher(pull, index),
    findCollection(machine),
  ]);
  const create = getCreateAssociatedTokenIdempotentInstruction({ payer: owner, ata: destination, owner: owner.address, mint, tokenProgram });
  const accounts = { owner, mesa, pull, asset, collection, activo, mint, vault, destination, tokenProgram, mplCoreProgram: MPL_CORE_PROGRAM, index };
  return { create, accounts, mesa };
}

/** A token voucher for its tokens. `token`: the one its tier promises. */
export async function cobrar(voucher: Voucher, token: Token): Promise<Instruction[]> {
  const { create, accounts } = await exitAccounts(voucher, token);
  return [create, await getCobrarInstructionAsync(accounts)];
}

/** A product voucher for USDC. */
export async function vender(voucher: Voucher, usdc: Token, minOut: bigint): Promise<Instruction[]> {
  const { create, accounts } = await exitAccounts(voucher, usdc);
  return [create, await getVenderInstructionAsync({ ...accounts, minOut })];
}

/** A product voucher for `token`, at the posted price. */
export async function cambiar(voucher: Voucher, token: Token, usdcMint: Address, minOut: bigint): Promise<Instruction[]> {
  const { create, accounts, mesa } = await exitAccounts(voucher, token);
  const [usdcActivo] = await findActivoPda({ mesa, mint: usdcMint });
  return [create, await getCambiarInstructionAsync({ ...accounts, usdcActivo, minOut })];
}

/** Test USDC, devnet only. The player still pays the fee and the rent in SOL. */
export async function grifo(player: TransactionSigner, usdcMint: Address): Promise<Instruction[]> {
  const [destination] = await findAssociatedTokenPda({ owner: player.address, mint: usdcMint, tokenProgram: TOKEN_PROGRAM });
  return [
    getCreateAssociatedTokenIdempotentInstruction({ payer: player, ata: destination, owner: player.address, mint: usdcMint }),
    await getGrifoInstructionAsync({ player, mint: usdcMint, destination }),
  ];
}

/** `armar` with the (activo, vault) pair of each promised mint, USDC included if a tier is a product. */
export async function armar(authority: TransactionSigner, machine: Address, mints: Address[]): Promise<Instruction> {
  const [mesa] = await findMesaPda({ machine });
  const pairs = await Promise.all(
    mints.map(async (mint) => {
      const [activo] = await findActivoPda({ mesa, mint });
      const [vault] = await findVaultPda({ activo });
      return [{ address: activo, role: AccountRole.WRITABLE }, { address: vault, role: AccountRole.READONLY }];
    }),
  );
  const ix = getArmarInstruction({ authority, mesa, machine });
  return { ...ix, accounts: [...ix.accounts, ...pairs.flat()] };
}

// ---------- points ----------

/** The approved numbers (9 Dec 2026): 0.05 USDC a point, 1 point per USDC sold, 0.8 exchanged, 300 a pull, 10 the boost, 3,000 USDC of budget. */
export const USDC_POR_PUNTO = 50_000n;
export const PUNTOS_APROBADOS: ConfigPuntosArgs = {
  venderBps: 500, cambiarBps: 400, puntosPorTiro: 300n, costoBoost: 10n, topeRespaldo: 3_000_000_000n, activo: true,
};

/** Points a receipt earns; the program's own formula. With the boost, double, within 2/3 of the spread. */
export function puntosDe(value: bigint, exitBps: number, puntosBps: number, usdcPorPunto: bigint, boost = false): bigint {
  const base = (value * BigInt(puntosBps)) / 10_000n / usdcPorPunto;
  if (!boost) return base;
  const tope = ((value - (value * BigInt(exitBps)) / 10_000n) * 2n) / 3n / usdcPorPunto;
  const doble = base * 2n;
  const techo = tope > base ? tope : base;
  return doble < techo ? doble : techo;
}

/** The gacha's record of a player and its pulls (the gacha's own seeds). */
export const findGachaPlayer = (machine: Address, player: Address) =>
  gachaPda("player", getAddressEncoder().encode(machine), getAddressEncoder().encode(player));
export const findGachaPull = (machine: Address, player: Address, nonce: bigint) =>
  gachaPda("pull", getAddressEncoder().encode(machine), getAddressEncoder().encode(player), getU64Encoder().encode(nonce));

async function usdcDeLaMesa(machine: Address, usdcMint: Address) {
  const [mesa] = await findMesaPda({ machine });
  const [usdcActivo] = await findActivoPda({ mesa, mint: usdcMint });
  const [[vault], [puntosMesa]] = await Promise.all([findVaultPda({ activo: usdcActivo }), findPuntosMesaPda({ mesa })]);
  return { mesa, usdcActivo, vault, puntosMesa };
}

/** Opens points at a desk; only receipts settled from then on earn. The authority signs. */
export async function initPuntos(authority: TransactionSigner, machine: Address, config: ConfigPuntosArgs = PUNTOS_APROBADOS, usdcPorPunto = USDC_POR_PUNTO): Promise<Instruction> {
  const [mesa] = await findMesaPda({ machine });
  const [puntosMesa] = await findPuntosMesaPda({ mesa });
  return getInitPuntosInstruction({ authority, mesa, puntosMesa, usdcPorPunto, config });
}

/** Credits the points of the voucher `asset`'s receipt to its `owner`. Anyone may pay: send it with `vender` or `cambiar`. */
export async function acreditar(payer: TransactionSigner, machine: Address, asset: Address, owner: Address, usdcMint: Address): Promise<Instruction> {
  const { mesa, usdcActivo, vault, puntosMesa } = await usdcDeLaMesa(machine, usdcMint);
  const [recibo] = await findReciboPda({ asset });
  const [[acreditado], [puntos]] = await Promise.all([findAcreditadoPda({ recibo }), findPuntosPda({ mesa, player: owner })]);
  return getAcreditarInstruction({ payer, mesa, puntosMesa, recibo, acreditado, puntos, usdcActivo, vault });
}

/** "Double points on the next credited swap", for the desk's boost price in points. */
export async function comprarBoost(player: TransactionSigner, machine: Address, usdcMint: Address): Promise<Instruction> {
  const { mesa, usdcActivo, puntosMesa } = await usdcDeLaMesa(machine, usdcMint);
  const [puntos] = await findPuntosPda({ mesa, player: player.address });
  return getComprarBoostInstruction({ player, mesa, puntosMesa, puntos, usdcActivo });
}

/**
 * A pack of `count` (1, 3 or 5) paid with points: the desk pays the ticket into her USDC account and the gacha's
 * `buy_pull` takes it in the same instruction. `nonce`: her next pull's (the gacha's player record, 0 if none).
 * Then the draw and the claims are a paid pack's.
 */
export async function tirarConPuntos(
  player: TransactionSigner, machine: Address, m: { usdcMint: Address; seller: Address }, nonce: bigint, count: number,
): Promise<Instruction[]> {
  const { mesa, usdcActivo, vault, puntosMesa } = await usdcDeLaMesa(machine, m.usdcMint);
  const [[puntos], [playerUsdc], [sellerUsdc], playerState, pull] = await Promise.all([
    findPuntosPda({ mesa, player: player.address }),
    findAssociatedTokenPda({ owner: player.address, mint: m.usdcMint, tokenProgram: TOKEN_PROGRAM }),
    findAssociatedTokenPda({ owner: m.seller, mint: m.usdcMint, tokenProgram: TOKEN_PROGRAM }),
    findGachaPlayer(machine, player.address),
    findGachaPull(machine, player.address, nonce),
  ]);
  return [
    getCreateAssociatedTokenIdempotentInstruction({ payer: player, ata: playerUsdc, owner: player.address, mint: m.usdcMint }),
    getTirarConPuntosInstruction({
      player, mesa, puntosMesa, puntos, usdcActivo, mint: m.usdcMint, vault, playerUsdc, machine, playerState, pull,
      seller: m.seller, sellerUsdc, gachaProgram: GACHA_PROGRAM, tokenProgram: TOKEN_PROGRAM, count,
    }),
  ];
}

// ---------- prices ----------

/** Raw units `cambiar` pays for a product worth `value` USDC base units; the program's own formula. */
export function cotizar(value: bigint, cambiarBps: number, activo: Pick<Activo, "price" | "expo" | "decimals">): bigint {
  if (activo.price.price === 0n) throw new Error("the asset has no price");
  const shift = activo.decimals - activo.expo - 10;
  const [up, down] = shift >= 0 ? [10n ** BigInt(shift), 1n] : [1n, 10n ** BigInt(-shift)];
  return (value * BigInt(cambiarBps) * up) / (activo.price.price * down);
}

const bandaBps = (activo: Pick<Activo, "anchorAt" | "limits">, now: bigint) => {
  const hours = (now - activo.anchorAt) / BAND_PERIOD_SECS;
  return (hours > 1n ? hours : 1n) * BigInt(activo.limits.maxJumpBps);
};

/** The highest price the program accepts at `now`: the top of the band or `max_price`, whichever is lower. */
export function precioTope(activo: Pick<Activo, "price" | "anchorPrice" | "anchorAt" | "limits">, now: bigint): bigint {
  const { maxPrice } = activo.limits;
  if (activo.price.price === 0n) return maxPrice;
  const top = activo.anchorPrice + (activo.anchorPrice * bandaBps(activo, now)) / 10_000n;
  return top < maxPrice ? top : maxPrice;
}

/** Whether the band lets the feeder post `price` at `now` (unix seconds). It widens by the hour. */
export function dentroDeBanda(activo: Pick<Activo, "price" | "anchorPrice" | "anchorAt" | "limits">, price: bigint, now: bigint): boolean {
  if (activo.price.price === 0n) return true;
  const bps = bandaBps(activo, now);
  const move = price > activo.anchorPrice ? price - activo.anchorPrice : activo.anchorPrice - price;
  return move * 10_000n <= activo.anchorPrice * bps;
}

/** The multiplier in force on a mint (1 without the extension) and its f64 bits, as `post_price` wants them. */
export function multiplicador(mint: Readonly<Uint8Array>, now: bigint): { value: number; bits: bigint } {
  const SCALED_UI_AMOUNT = 25;
  const d = new DataView(mint.buffer, mint.byteOffset, mint.byteLength);
  let value = 1;
  // Extensions start after the padded base (165) and the account type: type u16, length u16, value.
  for (let at = 166; at + 4 <= mint.length; at += 4 + d.getUint16(at + 2, true)) {
    const type = d.getUint16(at, true);
    if (type === 0) break;
    if (type !== SCALED_UI_AMOUNT) continue;
    const v = at + 4 + 32; // after the authority: multiplier, effective timestamp, new multiplier
    value = d.getFloat64(now >= d.getBigInt64(v + 8, true) ? v + 16 : v, true);
    break;
  }
  return { value, bits: new BigUint64Array(new Float64Array([value]).buffer)[0]! };
}

export type EstadoActivo = { address: Address; activo: Activo; multiplier: { value: number; bits: bigint } };

/** What the feeder reads before posting: exponent, limits, last price and band, and the mint's multiplier. */
export async function leerActivos(rpc: Rpc<GetMultipleAccountsApi>, machine: Address, mints: Address[], now: bigint): Promise<EstadoActivo[]> {
  const [mesa] = await findMesaPda({ machine });
  const pdas = await Promise.all(mints.map(async (mint) => (await findActivoPda({ mesa, mint }))[0]));
  const accounts = await fetchEncodedAccounts(rpc, [...pdas, ...mints]);
  return mints.map((mint, i) => {
    const activo = accounts[i]!;
    const mintAccount = accounts[mints.length + i]!;
    if (!activo.exists || !mintAccount.exists) throw new Error(`${mint} is not registered at this desk`);
    return { address: pdas[i]!, activo: decodeActivo(activo).data, multiplier: multiplicador(mintAccount.data as Uint8Array, now) };
  });
}

/** One `post_price`. Several fit in a transaction, but one refusal then drops them all. */
export async function publicarPrecio(feeder: TransactionSigner, machine: Address, mint: Address, price: PriceArgs): Promise<Instruction> {
  const [mesa] = await findMesaPda({ machine });
  const [activo] = await findActivoPda({ mesa, mint });
  return getPostPriceInstruction({ feeder, mesa, activo, mint, price });
}
export * from "./sugerido.ts";
