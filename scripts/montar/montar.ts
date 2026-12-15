/** Sets up machine #4 and its desk, step by step. Run with --help for usage. */
import { getCreateAccountWithSeedInstruction, getTransferSolInstruction } from "@solana-program/system";
import {
  AuthorityType, TOKEN_PROGRAM_ADDRESS, decodeMint, findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction, getMintToCheckedInstruction, getSetAuthorityInstruction,
} from "@solana-program/token";
import {
  TOKEN_2022_PROGRAM_ADDRESS, extension, getInitializeMint2Instruction as getInitializeMint2022Instruction, getMintSize,
  getPostInitializeInstructionsForMintExtensions, getPreInitializeInstructionsForMintExtensions,
} from "@solana-program/token-2022";
import {
  AccountRole, address, addEncoderSizePrefix, createAddressWithSeed, fetchEncodedAccount, fetchEncodedAccounts, getAddressEncoder, getProgramDerivedAddress, getU32Encoder, getUtf8Encoder,
  some, type Address, type Instruction, type KeyPairSigner,
} from "@solana/kit";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  PUNTOS_APROBADOS, USDC_POR_PUNTO, armar, decodePuntosMesa, decodeActivo, decodeMesa, findPuntosMesaPda, initPuntos, findActivoPda, findGrifoPda, findMesaPda, findVaultPda, getConfigurarActivoInstruction, getConfigurarMesaInstruction,
  getFondearInstruction, getInitMesaInstructionAsync, getPausarInstruction, getRegistrarActivoInstructionAsync, getSetTierInstruction, multiplicador,
  type Activo, type LimitsArgs, type Mesa, type TierKindArgs,
} from "../../client/src/index.ts";
import { findMachine, initMachine, leerMachine, open, setPrices, setTiers, type Machine } from "../gacha.ts";
import activosJson from "../precios/activos.json";
import { CoinGecko, configDesdeEnv } from "../precios/coingecko.ts";
import { aCadena, aDecimal, leerPrecio, por, type Precio } from "../precios/precio.ts";
import { conectar, enSol, enlace, enviar, leerLlave, reloj, simular, type Red } from "../red.ts";
import { despliegue } from "../mesa.ts";
import { MAQUINA, type Ficha } from "./maquina4.ts";
import { PRUEBA } from "./prueba.ts";
import { FERIA_15, FERIA_5, FERIA_50, FERIA_MIXTA, MULTI, MULTI_5, MULTI_50, MULTI_PRUEBA, PUNTOS_MULTI, hermanas } from "./multi.ts";
import { cantidadDelVale, faltante, pendientes, reservaUsdc } from "./plan.ts";

const AYUDA = `bun scripts/montar/montar.ts <step> [--dry-run]
  mints     creates the test tokens
  mesa      creates the machine (draft), the desk, its assets and tiers; run again to apply changes of maquina4.ts
            --recotizar  voucher amounts and price bounds from today's CoinGecko price
  fondear   mints and deposits what the vouchers promise plus the free inventory; gives the feeder SOL for fees
            (then post the first prices: bun scripts/precios/alimentador.ts --once)
  abrir     ONE transaction: opens the machine, arms the desk, hands the test USDC to the faucet. Irreversible
  emergencia  the feeder's key leaked. ONE transaction: pause cambiar, the new feeder in ALIMENTADOR, and every price dropped.
              Then "fondear" (SOL for the new feeder), the feeder --once with the new key, and "reanudar"
  reanudar  resumes cambiar (the pause never stops cobrar or vender)
  puntos    opens points at the desk (init_puntos with the approved numbers; only swaps from then on earn) and
            deposits the authority's test USDC as free USDC to back them, up to PUNTOS_FONDEO whole test USDC
            (default 3000, the budget). Run again after the authority receives more: it tops up to that amount
  --dry-run simulates and prints the same summary; sends nothing
Steps already done are skipped, so a step that failed halfway can be run again.
env: AUTORIDAD_KEYPAIR (pays, and is the authority of everything), ALIMENTADOR (the feeder's address), VENDEDOR (gets the
     tickets' test USDC; default: the authority), SOLANA_RPC_URL (default: devnet), RED_LOCAL=1 for a local network,
     MONTAJE: empty for machine #4, prueba for its trial (prueba.ts), multi for the multiplier machine (multi.ts),
     multi-prueba for its trial, multi-5 and multi-50 for the multiplier with those tickets,
     feria-5, feria-15 and feria-50 for the fair's multipliers, which share one test USDC: fondear all three before any abrir,
     feria-mixta for machine #4's prizes on that same test USDC: its reserve is deposited from the authority's balance`;

const MONTAJES = { "": MAQUINA, prueba: PRUEBA, multi: MULTI, "multi-prueba": MULTI_PRUEBA, "multi-5": MULTI_5, "multi-50": MULTI_50, "feria-5": FERIA_5, "feria-15": FERIA_15, "feria-50": FERIA_50, "feria-mixta": FERIA_MIXTA } as const;
const montaje = (process.env.MONTAJE ?? "") as keyof typeof MONTAJES;
if (!(montaje in MONTAJES)) throw new Error(`MONTAJE is one of: ${Object.keys(MONTAJES).map((k) => k || "(empty)").join(", ")}`);
const M = MONTAJES[montaje];
/** The multiplier desks earn points at a third of their spread; machine #4 and its trial at the approved numbers. */
const PUNTOS = (montaje.startsWith("multi") || montaje.startsWith("feria")) && montaje !== "feria-mixta" ? PUNTOS_MULTI(M) : { config: PUNTOS_APROBADOS, usdcPorPunto: USDC_POR_PUNTO };
/** Registrations per transaction: each creates two accounts. Measured with --dry-run. */
const REGISTROS_POR_TX = 4;

type Paso = { titulo: string; detalle: string[]; ixs: Instruction[] };
type Ctx = { red: Red; yo: KeyPairSigner; machine: Address; mesa: Address; recotizar: boolean };

const USDC = M.fichas.find((f) => !f.precio)!;
const programaDe = (f: Ficha) => (f.token2022 ? TOKEN_2022_PROGRAM_ADDRESS : TOKEN_PROGRAM_ADDRESS);
const mintDe = (yo: Address, f: Ficha) => createAddressWithSeed({ baseAddress: yo, programAddress: programaDe(f), seed: f.semilla });
const fichaDe = (vale: string) => M.fichas.find((f) => f.semilla.endsWith(`-${vale}`))!;
const ver = (crudo: bigint, f: Ficha) => `${aDecimal({ mantisa: crudo, exponente: -f.decimales })} ${f.simbolo}`;

// ---------- 1. mints ----------

const METADATA = address("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/** Token Metadata's CreateMetadataAccountV3, so wallets show that a classic token is a test. */
async function metadatos(yo: KeyPairSigner, mint: Address, f: Ficha): Promise<Instruction> {
  const dir = getAddressEncoder();
  const texto = addEncoderSizePrefix(getUtf8Encoder(), getU32Encoder());
  const [pda] = await getProgramDerivedAddress({ programAddress: METADATA, seeds: ["metadata", dir.encode(METADATA), dir.encode(mint)] });
  const firma = { address: yo.address, role: AccountRole.WRITABLE_SIGNER, signer: yo };
  return {
    programAddress: METADATA,
    accounts: [
      { address: pda, role: AccountRole.WRITABLE }, { address: mint, role: AccountRole.READONLY }, firma, firma, firma,
      { address: address("11111111111111111111111111111111"), role: AccountRole.READONLY },
    ],
    // 33, name, symbol, empty URI, fee 0, no creators, collection or uses; mutable; no collection details
    data: new Uint8Array([33, ...texto.encode(f.nombre), ...texto.encode(f.simbolo), ...texto.encode(""), 0, 0, 0, 0, 0, 1, 0]),
  };
}

async function pasosMints({ red, yo }: Ctx): Promise<Paso[]> {
  const pasos: Paso[] = [];
  for (const f of M.fichas) {
    const mint = await mintDe(yo.address, f);
    const cuenta = await fetchEncodedAccount(red.rpc, mint);
    if (cuenta.exists) {
      const { decimals } = decodeMint({ ...cuenta, data: cuenta.data.slice(0, 82) }).data;
      if (cuenta.programAddress !== programaDe(f) || decimals !== f.decimales) throw new Error(`${mint} exists and is not ${f.simbolo}`);
      continue;
    }
    // The stock's issuer powers, as on the real xStocks.
    const extensiones = f.token2022
      ? [
          extension("MetadataPointer", { authority: some(yo.address), metadataAddress: some(mint) }),
          extension("PermanentDelegate", { delegate: yo.address }),
          extension("ScaledUiAmountConfig", { authority: yo.address, multiplier: 1, newMultiplierEffectiveTimestamp: 0, newMultiplier: 1 }),
          extension("PausableConfig", { authority: some(yo.address), paused: false }),
          extension("TokenMetadata", { updateAuthority: some(yo.address), mint, name: f.nombre, symbol: f.simbolo, uri: "", additionalMetadata: new Map() }),
        ]
      : [];
    // The metadata is written after the mint exists: its space is added then, its rent is paid now.
    const space = f.token2022 ? getMintSize(extensiones.slice(0, -1)) : 82;
    const amount = await red.rpc.getMinimumBalanceForRentExemption(BigInt(f.token2022 ? getMintSize(extensiones) : 82)).send();
    const inicio = { mint, decimals: f.decimales, mintAuthority: yo.address, freezeAuthority: null };
    pasos.push({
      titulo: `create ${f.simbolo}`,
      detalle: [`mint ${mint} "${f.nombre}", ${f.decimales} decimals, ${f.token2022 ? "Token-2022: permanent delegate, pausable, scaled x1" : "SPL Token"}`, `stands for ${f.imita}`],
      ixs: [
        getCreateAccountWithSeedInstruction({ payer: yo, newAccount: mint, baseAccount: yo, base: yo.address, seed: f.semilla, amount, space, programAddress: programaDe(f) }),
        ...(f.token2022
          ? [...getPreInitializeInstructionsForMintExtensions(mint, extensiones), getInitializeMint2022Instruction(inicio), ...getPostInitializeInstructionsForMintExtensions(mint, yo, extensiones)]
          : [getInitializeMint2Instruction(inicio), await metadatos(yo, mint, f)]),
      ],
    });
  }
  return pasos;
}

// ---------- 2. machine and desk ----------

async function leerTodo({ red, yo, machine, mesa }: Ctx) {
  const dirs = await Promise.all(M.fichas.map(async (f) => {
    const mint = await mintDe(yo.address, f);
    const [activo] = await findActivoPda({ mesa, mint });
    const [vault] = await findVaultPda({ activo });
    return { f, mint, activo, vault };
  }));
  // One request: the public RPC answers many parallel reads with 429.
  const [cm, cd, ...resto] = await fetchEncodedAccounts(red.rpc, [machine, mesa, ...dirs.flatMap((d) => [d.mint, d.activo, d.vault])]);
  const fichas = dirs.map(({ f, mint, activo, vault }, i) => {
    const [m, a, v] = resto.slice(i * 3, i * 3 + 3);
    if (!m!.exists) throw new Error(`${f.simbolo} does not exist: run "mints" first`);
    return {
      f, mint, activo, vault, datosMint: m!.data as Uint8Array, estado: a!.exists ? decodeActivo(a!).data : null,
      boveda: v!.exists ? Buffer.from(v!.data as Uint8Array).readBigUInt64LE(64) : 0n,
    };
  });
  return { maquina: cm!.exists ? leerMachine(cm!.data) : null, desk: cd!.exists ? decodeMesa(cd!).data : null, fichas };
}
type Todo = Awaited<ReturnType<typeof leerTodo>>;

/** CoinGecko's price now, by `semilla`. */
async function preciosVivos(): Promise<Map<string, Precio>> {
  const cg = new CoinGecko(configDesdeEnv(process.env));
  const con = M.fichas.filter((f) => f.precio).map((f) => ({ f, id: activosJson.find((a) => a.simbolo === f.precio!.activo)!.id }));
  const r = await cg.precios(con.map((x) => x.id));
  return new Map(con.map(({ f, id }) => {
    const o = r.get(id);
    if (!o || o.usd.mantisa <= 0n || Date.now() / 1000 - o.actualizadoEn > M.edadMaxPrecioSecs) throw new Error(`CoinGecko has no fresh price for ${f.precio!.activo}`);
    return [f.semilla, o.usd];
  }));
}
const escala = (datosMint: Uint8Array) => leerPrecio(String(multiplicador(datosMint, BigInt(Math.floor(Date.now() / 1000))).value));

const niveles = () => M.premios.map((p) => ({ cap: p.piezas * M.multiplicarPiezas, name: p.nombre, uri: p.uri }));

/** What differs between maquina4.ts and the machine, for the fields that can still change. */
function cambiosMaquina(yo: KeyPairSigner, machine: Address, m: Machine): Instruction[] {
  const iguales = JSON.stringify(m.tiers.map(({ cap, name, uri }) => ({ cap, name, uri }))) === JSON.stringify(niveles());
  if (!iguales && m.status !== "draft") throw new Error("the machine is open: its tiers can no longer change");
  return [
    ...(iguales ? [] : [setTiers(yo, machine, niveles())]),
    ...(m.priceUsdc === M.precioUsdc && m.priceLamports === M.precioLamports ? [] : [setPrices(yo, machine, M.precioLamports, M.precioUsdc)]),
  ];
}
const mismosTerminos = (d: Mesa) =>
  d.terms.venderBps === M.terminos.venderBps && d.terms.cambiarBps === M.terminos.cambiarBps && d.terms.windowSecs === M.terminos.windowSecs;

async function pasosMesa(c: Ctx): Promise<Paso[]> {
  const { red, yo, machine, mesa } = c;
  const t = await leerTodo(c);
  const alimentador = address(process.env.ALIMENTADOR || t.desk?.feeder || falta("ALIMENTADOR", "the feeder's address"));
  const usdc = t.fichas.find((x) => x.f === USDC)!;
  const seller = address(process.env.VENDEDOR || t.maquina?.seller || yo.address);
  const detalle: string[] = [];
  const ixs: Instruction[] = [];

  if (!t.maquina) {
    ixs.push(
      await initMachine(yo, {
        id: M.id, seller, usdcMint: usdc.mint, priceLamports: M.precioLamports, priceUsdc: M.precioUsdc, erValidator: address(M.validador), name: M.coleccion, uri: M.coleccionUri,
      }),
      setTiers(yo, machine, niveles()),
    );
    detalle.push(`machine #${M.id} ${machine}, ticket ${ver(M.precioUsdc, USDC)}, seller ${seller}`, ...niveles().map((n) => `  ${n.cap} x ${n.name}`));
  } else {
    if (t.maquina.usdcMint !== usdc.mint || t.maquina.seller !== seller) throw new Error("the machine exists with another USDC mint or seller, which cannot change: use another id in maquina4.ts");
    const x = cambiosMaquina(yo, machine, t.maquina);
    if (x.length) detalle.push("machine: new tiers or price");
    ixs.push(...x);
  }
  // The gacha pays the seller's token account and does not create it.
  const [cuentaVendedor] = await findAssociatedTokenPda({ owner: seller, mint: usdc.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  if (!(await fetchEncodedAccount(red.rpc, cuentaVendedor)).exists) {
    ixs.push(getCreateAssociatedTokenIdempotentInstruction({ payer: yo, ata: cuentaVendedor, owner: seller, mint: usdc.mint }));
    detalle.push(`seller's test USDC account ${cuentaVendedor}`);
  }

  if (!t.desk) {
    ixs.push(await getInitMesaInstructionAsync({ authority: yo, machine, usdcMint: usdc.mint, feeder: alimentador, terms: M.terminos }));
    detalle.push(`desk ${mesa}: sell ${M.terminos.venderBps} bps, exchange ${M.terminos.cambiarBps} bps, window ${M.terminos.windowSecs / 86_400} days, feeder ${alimentador}`);
  } else if (t.desk.feeder !== alimentador || !mismosTerminos(t.desk)) {
    ixs.push(getConfigurarMesaInstruction({ authority: yo, mesa, feeder: alimentador, terms: mismosTerminos(t.desk) ? null : M.terminos }));
    detalle.push(`desk: feeder ${alimentador}${mismosTerminos(t.desk) ? "" : ", new rates or window"}`);
  }

  const armada = t.desk?.armed ?? false;
  const precios = await preciosVivos();
  const registros: { detalle: string; ix: Instruction }[] = [];
  for (const x of t.fichas) {
    const vivo = precios.get(x.f.semilla);
    const expo = x.estado?.expo ?? (x.f.precio ? activosJson.find((a) => a.simbolo === x.f.precio!.activo)!.expo : -6);
    const limits = limites(x.f, vivo && aCadena(por(vivo, escala(x.datosMint)), expo));
    let ix: Instruction;
    if (!x.estado) ix = await getRegistrarActivoInstructionAsync({ authority: yo, mesa, mint: x.mint, tokenProgram: programaDe(x.f), mirrors: address(x.f.imita), expo, limits });
    else if ((c.recotizar && vivo) || x.estado.limits.maxJumpBps !== limits.maxJumpBps || x.estado.limits.maxAgeSecs !== limits.maxAgeSecs)
      ix = getConfigurarActivoInstruction({ authority: yo, mesa, activo: x.activo, limits });
    else continue;
    const linea = `${x.estado ? "CHANGE" : "register"} ${x.f.simbolo}: ${vivo ? `price ${aDecimal(vivo)} USD, accepted from ${limits.minPrice} to ${limits.maxPrice} (expo ${expo})` : "no price"}${x.estado ? "; drops its price: post one again" : ""}`;
    // USDC goes with the desk: the tiers and `abrir` need it.
    if (x.f === USDC) ixs.push(ix), detalle.push(linea);
    else registros.push({ detalle: linea, ix });
  }

  M.premios.forEach((p, index) => {
    const antes = t.desk?.tiers[index]?.kind;
    const x = p.vale ? t.fichas.find((y) => y.f === fichaDe(p.vale!))! : null;
    let kind: TierKindArgs;
    if (x) {
      // An amount already set is kept: a resumed setup must not re-price what is funded.
      if (antes?.__kind === "Fungible" && antes.mint === x.mint && !(c.recotizar && !armada)) return;
      kind = { __kind: "Fungible", mint: x.mint, amount: cantidadDelVale(p.valor, precios.get(x.f.semilla)!, x.f.decimales, escala(x.datosMint)) };
    } else {
      if (antes?.__kind === "Physical" && antes.value === p.valor) return;
      kind = { __kind: "Physical", value: p.valor };
    }
    ixs.push(getSetTierInstruction({ authority: yo, mesa, index, kind }));
    detalle.push(`tier ${index} ${p.nombre}: ${x ? `${ver((kind as { amount: bigint }).amount, x.f)}, worth` : "worth"} ${ver(p.valor, USDC)}`);
  });
  const pasos: Paso[] = ixs.length ? [{ titulo: "machine and desk", detalle, ixs }] : [];
  for (let i = 0; i < registros.length; i += REGISTROS_POR_TX) {
    const parte = registros.slice(i, i + REGISTROS_POR_TX);
    pasos.push({ titulo: `assets ${i + 1} to ${i + parte.length} of ${registros.length}`, detalle: parte.map((r) => r.detalle), ixs: parte.map((r) => r.ix) });
  }
  return pasos;
}

function limites(f: Ficha, precio?: bigint): LimitsArgs {
  const base = { minLiquidityUsd: 0n, maxPremiumBps: 0 }; // off: liquidity needs a CoinGecko key, and a missing reference would stop `cambiar`
  if (!f.precio || !precio) return { ...base, active: false, minPrice: 1_000_000n, maxPrice: 1_000_000n, maxJumpBps: 1, maxAgeSecs: 1 }; // USDC has no price
  return {
    ...base, active: true, maxJumpBps: f.precio.maxJumpBps, maxAgeSecs: M.edadMaxPrecioSecs,
    minPrice: (precio * f.precio.minBps) / 10_000n, maxPrice: (precio * f.precio.maxBps) / 10_000n,
  };
}

// ---------- 3. funds ----------

/** What the desk owes in a token: the account's figure once armed, the tiers' before. */
function reserva(t: Todo, f: Ficha, mint: Address, estado: Activo): bigint {
  if (t.desk!.armed) return estado.reserved;
  if (f === USDC) return reservaUsdc(M);
  return t.desk!.tiers.reduce((s, x, i) => (x.kind.__kind === "Fungible" && x.kind.mint === mint ? s + x.kind.amount * BigInt(t.maquina!.tiers[i]!.cap) : s), 0n);
}

async function pasosFondear(c: Ctx): Promise<Paso[]> {
  const { red, yo } = c;
  const t = await leerTodo(c);
  if (!t.desk || !t.maquina) throw new Error('there is no desk: run "mesa" first');
  const precios = await preciosVivos();
  const pasos: Paso[] = [];
  for (const { f, mint, activo, vault, estado, boveda, datosMint } of t.fichas) {
    const promesa = reserva(t, f, mint, estado!);
    const libre = f.precio ? cantidadDelVale(f.precio.libreUsd, precios.get(f.semilla)!, f.decimales, escala(datosMint)) : M.usdcLibre;
    const amount = faltante({ reserva: promesa, libre, boveda });
    if (!amount) continue;
    const autoridad = decodeMint({ ...(await fetchEncodedAccount(red.rpc, mint)), data: datosMint.slice(0, 82) } as never).data.mintAuthority;
    if (!(autoridad.__option === "Some" && autoridad.value === yo.address)) {
      // The faucet holds this mint (a shared test USDC already handed over): deposit from the authority's own balance.
      const [origen] = await findAssociatedTokenPda({ owner: yo.address, mint, tokenProgram: programaDe(f) });
      const cuenta = await fetchEncodedAccount(red.rpc, origen);
      const tiene = cuenta.exists ? Buffer.from(cuenta.data).readBigUInt64LE(64) : 0n;
      if (tiene < amount) throw new Error(`${f.simbolo}: the vault needs ${ver(amount, f)} and the authority holds ${ver(tiene, f)}; nobody can mint it, the faucet holds the mint`);
      pasos.push({
        titulo: `fund ${f.simbolo}`,
        detalle: [`deposit ${ver(amount, f)} of the authority's ${ver(tiene, f)} into vault ${vault} (${activo})`, `promised to vouchers ${ver(promesa, f)}; free ${ver(libre, f)}`],
        ixs: [getFondearInstruction({ funder: yo, activo, mint, source: origen, vault, tokenProgram: programaDe(f), amount })],
      });
      continue;
    }
    // Minted straight into the vault: no token account of the authority, no rent. Free inventory is computed.
    pasos.push({
      titulo: `fund ${f.simbolo}`,
      detalle: [`mint ${ver(amount, f)} into vault ${vault} (${activo})`, `promised to vouchers ${ver(promesa, f)}; free ${f === USDC ? "for points" : "for cambiar"} ${ver(libre, f)}`],
      ixs: [getMintToCheckedInstruction({ mint, token: vault, mintAuthority: yo, amount, decimals: f.decimales }, { programAddress: programaDe(f) })],
    });
  }
  const { value: tiene } = await red.rpc.getBalance(t.desk.feeder).send();
  if (t.desk.feeder !== yo.address && tiene < M.solAlimentador / 2n)
    pasos.push({
      titulo: "SOL for the feeder", detalle: [`${enSol(M.solAlimentador - tiene)} SOL to ${t.desk.feeder}`],
      ixs: [getTransferSolInstruction({ source: yo, destination: t.desk.feeder, amount: M.solAlimentador - tiene })],
    });
  return pasos;
}

// ---------- 4. open ----------

async function pasosAbrir(c: Ctx): Promise<Paso[]> {
  const { red, yo, machine, mesa } = c;
  const t = await leerTodo(c);
  if (!t.desk || !t.maquina) throw new Error('there is no desk: run "mesa" first');
  const usdc = t.fichas.find((x) => x.f === USDC)!;
  const [grifo] = await findGrifoPda();
  const autoridad = decodeMint({ ...(await fetchEncodedAccount(red.rpc, usdc.mint)), data: usdc.datosMint } as never).data.mintAuthority;
  const entregado = autoridad.__option === "Some" && autoridad.value === grifo;
  const ixs: Instruction[] = [];
  const detalle: string[] = [];
  if (!t.desk.armed) {
    if (cambiosMaquina(yo, machine, t.maquina).length || !mismosTerminos(t.desk)) throw new Error('maquina4.ts changed: run "mesa" first');
    const ahora = await reloj(red);
    M.premios.forEach((p, i) => {
      const k = t.desk!.tiers[i]!.kind;
      if (!p.vale) {
        if (k.__kind !== "Physical" || k.value !== p.valor) throw new Error(`maquina4.ts changed ${p.nombre}: run "mesa" first`);
        return;
      }
      const x = t.fichas.find((y) => y.f === fichaDe(p.vale!))!;
      const precio = x.estado!.price;
      if (k.__kind !== "Fungible" || k.mint !== x.mint) throw new Error(`${p.nombre} has no terms: run "mesa" first`);
      if (precio.price === 0n || ahora - precio.observedAt > BigInt(M.edadMaxPrecioSecs)) throw new Error(`${x.f.simbolo} has no fresh price: run the feeder first`);
      // Catches a quote from days ago and a value changed in maquina4.ts without --recotizar.
      const valor = (k.amount * precio.price * 1_000_000n) / 10n ** BigInt(x.f.decimales - x.estado!.expo);
      if (valor * 10n < p.valor * 9n || valor * 10n > p.valor * 11n) throw new Error(`${p.nombre} is worth ${ver(valor, USDC)}, not ${ver(p.valor, USDC)}: run "mesa --recotizar" and "fondear"`);
      detalle.push(`${p.nombre}: ${ver(k.amount, x.f)}, worth ${ver(valor, USDC)} at the posted price`);
    });
    // Together: if a vault is short, the machine does not open and the faucet gets nothing.
    if (t.maquina.status !== "open") ixs.push(open(yo, machine));
    ixs.push(await armar(yo, machine, t.fichas.map((x) => x.mint)));
    detalle.push(`open machine ${machine} and arm desk ${mesa}. Tiers, rates and window freeze for good`, ...t.fichas.map((x) => `  vault ${x.vault} holds ${ver(x.boveda, x.f)}`));
  }
  if (!entregado) {
    // A shared test USDC: once the faucet holds the mint nobody can fill a sister's vault.
    for (const h of hermanas(M)) {
      const [mesaH] = await findMesaPda({ machine: await findMachine(yo.address, h.id) });
      const [activoH] = await findActivoPda({ mesa: mesaH, mint: usdc.mint });
      const [vaultH] = await findVaultPda({ activo: activoH });
      const cuenta = await fetchEncodedAccount(red.rpc, vaultH);
      const tiene = cuenta.exists ? Buffer.from(cuenta.data).readBigUInt64LE(64) : 0n;
      const debe = reservaUsdc(h) + h.usdcLibre;
      if (tiene < debe) throw new Error(`the ${ver(h.precioUsdc, USDC)} machine shares this test USDC and its vault holds ${ver(tiene, USDC)} of ${ver(debe, USDC)}: run "mesa" and "fondear" for it first`);
    }
    ixs.push(getSetAuthorityInstruction({ owned: usdc.mint, owner: yo, authorityType: AuthorityType.MintTokens, newAuthority: grifo }));
    detalle.push(`test USDC mint authority to the faucet ${grifo}. Cannot be undone`);
  }
  return ixs.length ? [{ titulo: "open, arm and hand over the faucet", detalle, ixs }] : [];
}

// ---------- a leaked feeder key ----------

async function pasosEmergencia(c: Ctx): Promise<Paso[]> {
  const { yo, mesa } = c;
  const t = await leerTodo(c);
  const feeder = address(process.env.ALIMENTADOR || falta("ALIMENTADOR", "the NEW feeder's address"));
  if (!t.desk) throw new Error("there is no desk");
  if (t.desk.feeder === feeder) throw new Error("ALIMENTADOR is still the desk's current feeder: create a new key");
  const precios = await preciosVivos();
  const ixs: Instruction[] = [getPausarInstruction({ authority: yo, mesa, paused: true }), getConfigurarMesaInstruction({ authority: yo, mesa, feeder, terms: null })];
  for (const x of t.fichas) {
    const vivo = precios.get(x.f.semilla);
    ixs.push(getConfigurarActivoInstruction({ authority: yo, mesa, activo: x.activo, limits: limites(x.f, vivo && aCadena(por(vivo, escala(x.datosMint)), x.estado!.expo)) }));
  }
  return [{ titulo: "pause cambiar, replace the feeder and drop every price", detalle: [`feeder ${t.desk.feeder} -> ${feeder}`, "new price bounds around CoinGecko's price now"], ixs }];
}

async function pasosReanudar(c: Ctx): Promise<Paso[]> {
  const t = await leerTodo(c);
  if (!t.desk?.paused) return [];
  const sin = t.fichas.filter((x) => x.f.precio && !x.estado!.price.price);
  if (sin.length) throw new Error(`post prices first: ${sin.map((x) => x.f.simbolo).join(", ")}`);
  return [{ titulo: "resume cambiar", detalle: [`desk ${c.mesa}`], ixs: [getPausarInstruction({ authority: c.yo, mesa: c.mesa, paused: false })] }];
}

// ---------- points ----------

async function pasosPuntos(c: Ctx): Promise<Paso[]> {
  const { red, yo, machine, mesa } = c;
  const t = await leerTodo(c);
  if (!t.desk?.armed) throw new Error("the desk is not armed: points come after abrir");
  const usdc = t.fichas.find((x) => x.f === USDC)!;
  const pasos: Paso[] = [];
  const [puntosMesa] = await findPuntosMesaPda({ mesa });
  const [cuenta, origen] = await fetchEncodedAccounts(red.rpc, [puntosMesa, (await findAssociatedTokenPda({ owner: yo.address, mint: usdc.mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0]]);
  const { config, usdcPorPunto } = PUNTOS;
  const pm = cuenta!.exists ? decodePuntosMesa(cuenta!).data : null;
  if (!pm) {
    pasos.push({
      titulo: "open points",
      detalle: [
        `points ${puntosMesa} of desk ${mesa}`,
        `1 point = ${ver(usdcPorPunto, USDC)} of backing, fixed for good`,
        `earn ${config.venderBps} bps of the prize's value with vender, ${config.cambiarBps} with cambiar`,
        `a pull ${config.puntosPorTiro} points, the boost ${config.costoBoost}, budget ${ver(BigInt(config.topeRespaldo), USDC)}`,
        "only swaps settled from now on earn",
      ],
      ixs: [await initPuntos(yo, machine, config, usdcPorPunto)],
    });
  }
  const libre = usdc.boveda - usdc.estado!.reserved;
  const objetivo = BigInt(process.env.PUNTOS_FONDEO ?? "3000") * 1_000_000n;
  const tiene = origen!.exists ? Buffer.from(origen!.data as Uint8Array).readBigUInt64LE(64) : 0n;
  const falta = objetivo > libre ? objetivo - libre : 0n;
  const monto = falta < tiene ? falta : tiene;
  if (monto > 0n) {
    pasos.push({
      titulo: "back points with test USDC",
      detalle: [
        `free test USDC in vault ${usdc.vault}: ${ver(libre, USDC)}; target ${ver(objetivo, USDC)}`,
        `deposit ${ver(monto, USDC)} of the authority's ${ver(tiene, USDC)}: room for ${(libre + monto) / usdcPorPunto} more points`,
        ...(monto < falta ? [`${ver(falta - monto, USDC)} short of the target: the faucet holds the mint, so only tickets refill the authority`] : []),
      ],
      ixs: [getFondearInstruction({ funder: yo, activo: usdc.activo, mint: usdc.mint, source: address(origen!.address), vault: usdc.vault, tokenProgram: TOKEN_PROGRAM_ADDRESS, amount: monto })],
    });
  } else if (!pasos.length) {
    console.log(`  free test USDC ${ver(libre, USDC)}, authority holds ${ver(tiene, USDC)}`);
  }
  return pasos;
}

/** The public addresses, for the player's script, the feeder and the web. */
async function guardar(c: Ctx) {
  const t = await leerTodo(c);
  const url = despliegue(c.red);
  mkdirSync(new URL(".", url), { recursive: true });
  const tokens = Object.fromEntries(t.fichas.map((x) => [x.f.simbolo, { mint: x.mint, mirrors: x.f.imita }]));
  writeFileSync(url, `${JSON.stringify({ machine: c.machine, mesa: c.mesa, authority: c.yo.address, feeder: t.desk!.feeder, seller: t.maquina!.seller, collection: t.maquina!.collection, tokens }, null, 2)}\n`);
  console.log(`addresses written to ${url.pathname}`);
}

// ---------- run ----------

const PASOS = { mints: pasosMints, mesa: pasosMesa, fondear: pasosFondear, abrir: pasosAbrir, emergencia: pasosEmergencia, reanudar: pasosReanudar, puntos: pasosPuntos };
function falta(variable: string, que: string): never {
  throw new Error(`set ${variable} to ${que}`);
}

async function main() {
  const [nombre, ...opciones] = process.argv.slice(2);
  const mala = opciones.find((o) => o !== "--dry-run" && !(o === "--recotizar" && nombre === "mesa"));
  if (!nombre || !(nombre in PASOS) || mala) {
    console.log(AYUDA);
    process.exitCode = nombre === "--help" ? 0 : 1;
    return;
  }
  const simula = opciones.includes("--dry-run");
  const red = await conectar();
  const sinArte = pendientes(M);
  if (red.nombre === "devnet" && sinArte.length) throw new Error(`refused on devnet: maquina4.ts still has placeholder image URIs (${sinArte.join(", ")})`);
  const yo = await leerLlave(process.env.AUTORIDAD_KEYPAIR, "AUTORIDAD_KEYPAIR");
  const machine = await findMachine(yo.address, M.id);
  const [mesa] = await findMesaPda({ machine });
  const c: Ctx = { red, yo, machine, mesa, recotizar: opciones.includes("--recotizar") };
  const saldo = async () => (await red.rpc.getBalance(yo.address, { commitment: "confirmed" }).send()).value;
  const antes = await saldo();
  console.log(`${nombre}${simula ? " (DRY RUN, nothing is sent)" : ""}\n  network ${red.nombre} ${new URL(red.url).host}\n  payer   ${yo.address}, ${enSol(antes)} SOL`);

  const pasos = await PASOS[nombre as keyof typeof PASOS](c);
  if (!pasos.length) console.log("  nothing to do: already done");
  let total = 0n;
  for (const p of pasos) {
    console.log(`\n${p.titulo}`);
    for (const d of p.detalle) console.log(`  ${d}`);
    const s = await simular(red, yo, p.ixs);
    total += s.costo;
    console.log(`  simulated: ${enSol(s.costo)} SOL, ${s.cu} CU, ${s.bytes} bytes`);
    if (!simula) console.log(`  sent: ${enlace(red, await enviar(red, yo, p.ixs))}`);
  }
  console.log(`\ntotal ${enSol(simula ? total : antes - (await saldo()))} SOL${simula ? " (simulated)" : ""}`);
  if (["mesa", "abrir", "emergencia"].includes(nombre) && !simula) await guardar(c);
}

await main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
