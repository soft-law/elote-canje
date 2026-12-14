//! The harness: the compiled desk, the real gacha and the real Metaplex Core in LiteSVM, with
//! signature verification on. `Env::send` checks the reserve invariant after every transaction.
#![allow(dead_code)]

pub mod gacha;

use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use anchor_spl::{
    associated_token::{
        get_associated_token_address_with_program_id,
        spl_associated_token_account::instruction::create_associated_token_account_idempotent,
    },
    token_2022::spl_token_2022::{
        self as t22,
        extension::{self as ext, ExtensionType, StateWithExtensions},
    },
};
#[allow(unused_imports)] // each test file uses its own part
pub use elote_canje::{self as desk, errors::CanjeError as E, ConfigPuntos, Exit, Limits, Price, Terms, TierKind};
pub use litesvm::{
    types::{FailedTransactionMetadata, TransactionMetadata},
    LiteSVM,
};
pub use solana_instruction::{error::InstructionError, AccountMeta, Instruction};
pub use solana_keypair::Keypair;
pub use solana_pubkey::{pubkey, Pubkey};
pub use solana_signer::Signer;
use solana_transaction::Transaction;
pub use solana_transaction_error::TransactionError;

pub const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
pub const NOW: i64 = 1_797_000_000;
pub const DAY: i64 = 86_400;
pub const SOL: u64 = 1_000_000_000;
pub const USD: u64 = 1_000_000;

/// The test machine: two token tiers and two product tiers.
pub const MEME: u8 = 0;
pub const BOTTLE: u8 = 1;
pub const STOCK: u8 = 2;
pub const MEZCAL: u8 = 3;
pub const CAPS: [u32; 4] = [4, 3, 2, 2];
pub const MEME_AMOUNT: u64 = 263_157_894_736; // 5 USD at 0.0000019, 5 decimals
pub const STOCK_AMOUNT: u64 = 9_700_000;
pub const BOTTLE_VALUE: u64 = 25 * USD;
pub const MEZCAL_VALUE: u64 = 15 * USD + 1;
pub const TERMS: Terms = Terms { vender_bps: 8_500, cambiar_bps: 8_800, window_secs: 7 * DAY as u32 };
pub const MEME_PRICE: u64 = 1_900_000; // 0.0000019 at 10^-12
pub const STOCK_PRICE: u64 = 412_370_000_000_000;
pub const MULTIPLIER: f64 = 1.25;

pub type Sent = Result<TransactionMetadata, Box<FailedTransactionMetadata>>;

#[derive(Clone, Copy, Debug)]
pub struct Coin {
    pub mint: Pubkey,
    pub program: Pubkey,
    pub decimals: u8,
}

/// A prize of a pull.
#[derive(Clone, Copy, Debug)]
pub struct Vale {
    pub pull: Pubkey,
    pub index: u8,
    pub asset: Pubkey,
}

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub feeder: Keypair,
    pub seller: Pubkey,
    pub machine: Pubkey,
    pub mesa: Pubkey,
    pub usdc: Coin,
    pub meme: Coin,
    pub stock: Coin,
    /// The issuer emptied a vault: it may hold less than its reserve.
    pub issuer_took: bool,
    /// Every player whose points an instruction built here touched: `check_reserves` adds them up.
    pub con_puntos: std::cell::RefCell<Vec<Pubkey>>,
    /// Every voucher a `cambiar` or `liberar` built here names: `check_reserves` follows each one.
    pub vistos: std::cell::RefCell<Vec<Vale>>,
    /// The program loaded is a build from before `liberar`: its `cambiar` frees the USDC at any time.
    pub build_anterior: bool,
    /// Vouchers whose `cambiar` was built while `build_anterior`.
    pub de_antes: std::cell::RefCell<Vec<Pubkey>>,
}

/// The approved numbers: 0.05 USDC a point, 1 point per USDC with `vender`, 0.8 with `cambiar`, 300
/// a pull, 10 the boost, 3,000 USDC of budget.
pub const USDC_POR_PUNTO: u64 = 50_000;
pub const PUNTOS: ConfigPuntos = ConfigPuntos {
    vender_bps: 500,
    cambiar_bps: 400,
    puntos_por_tiro: 300,
    costo_boost: 10,
    tope_respaldo: 3_000 * USD,
    activo: true,
};

pub fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &desk::ID).0
}
pub fn mesa_of(machine: &Pubkey) -> Pubkey {
    pda(&[b"mesa", machine.as_ref()])
}
pub fn recibo_of(asset: &Pubkey) -> Pubkey {
    pda(&[b"recibo", asset.as_ref()])
}
pub fn liberado_of(asset: &Pubkey) -> Pubkey {
    pda(&[b"liberado", asset.as_ref()])
}
pub fn ata(owner: &Pubkey, c: &Coin) -> Pubkey {
    get_associated_token_address_with_program_id(owner, &c.mint, &c.program)
}
pub fn create_ata(payer: &Pubkey, owner: &Pubkey, c: &Coin) -> Instruction {
    create_associated_token_account_idempotent(payer, owner, &c.mint, &c.program)
}
pub fn ix(accounts: impl ToAccountMetas, args: impl InstructionData) -> Instruction {
    Instruction { program_id: desk::ID, accounts: accounts.to_account_metas(None), data: args.data() }
}
pub fn limits() -> Limits {
    Limits {
        active: true,
        min_price: 1,
        max_price: u64::MAX,
        max_jump_bps: 3_000,
        max_age_secs: 600,
        min_liquidity_usd: 0,
        max_premium_bps: 0,
    }
}

/// The custom code of a failed transaction; panics if it landed or failed otherwise.
pub fn code(r: Sent) -> u32 {
    match r.expect_err("the transaction should fail").err {
        TransactionError::InstructionError(_, InstructionError::Custom(c)) => c,
        other => panic!("not a custom error: {other:?}"),
    }
}
#[track_caller]
pub fn refused(r: Sent, e: E) {
    let name = format!("{e:?}");
    assert_eq!(code(r), 6000 + e as u32, "expected {name}");
}

impl Env {
    /// Programs, mints and an open-able machine (still Draft) with `CAPS`; no desk.
    pub fn bare() -> Self {
        let mut svm = LiteSVM::new();
        let built = concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/elote_canje.so");
        let so = std::env::var("ELOTE_CANJE_SO").unwrap_or_else(|_| built.into());
        svm.add_program_from_file(desk::ID, so).expect("build the program first: see README.md");
        gacha::load(&mut svm);
        let mut clock: solana_clock::Clock = svm.get_sysvar();
        clock.unix_timestamp = NOW;
        svm.set_sysvar(&clock);
        let (admin, feeder) = (Keypair::new(), Keypair::new());
        svm.airdrop(&admin.pubkey(), 1_000 * SOL).unwrap();
        svm.airdrop(&feeder.pubkey(), SOL).unwrap();
        let seller = Pubkey::new_unique();
        svm.airdrop(&seller, SOL).unwrap();
        let machine = gacha::machine(&admin.pubkey(), 4);
        let none = Coin { mint: Pubkey::default(), program: TOKEN, decimals: 0 };
        let mut env = Env {
            svm,
            admin,
            feeder,
            seller,
            machine,
            mesa: mesa_of(&machine),
            usdc: none,
            meme: none,
            stock: none,
            issuer_took: false,
            con_puntos: Default::default(),
            vistos: Default::default(),
            build_anterior: false,
            de_antes: Default::default(),
        };
        env.usdc = env.new_mint(TOKEN, 6, &[]);
        env.meme = env.new_mint(TOKEN, 5, &[]);
        env.stock = env.new_mint(
            TOKEN_2022,
            8,
            &[ExtensionType::ScaledUiAmount, ExtensionType::Pausable, ExtensionType::PermanentDelegate],
        );
        let me = env.admin.pubkey();
        let ixs = [
            gacha::init_machine(&me, 4, &env.seller, &env.usdc.mint, SOL / 10, 15 * USD),
            gacha::set_tiers(&me, &machine, &CAPS),
        ];
        env.admin_send(&ixs).unwrap();
        env
    }

    /// The desk with its assets registered and every tier set, the vaults empty.
    pub fn configured() -> Self {
        let mut env = Self::bare();
        env.admin_send(&[env.init_mesa_ix(&env.admin.pubkey())]).unwrap();
        for coin in [env.usdc, env.meme, env.stock] {
            env.admin_send(&[env.registrar_ix(&coin, limits())]).unwrap();
        }
        let kinds = [
            TierKind::Fungible { mint: env.meme.mint, amount: MEME_AMOUNT },
            TierKind::Physical { value: BOTTLE_VALUE },
            TierKind::Fungible { mint: env.stock.mint, amount: STOCK_AMOUNT },
            TierKind::Physical { value: MEZCAL_VALUE },
        ];
        let ixs: Vec<_> = kinds.iter().enumerate().map(|(i, k)| env.set_tier_ix(i as u8, *k)).collect();
        env.admin_send(&ixs).unwrap();
        env
    }

    /// Exactly what `armar` must reserve.
    pub fn needs(&self) -> [(Coin, u64); 3] {
        // 25 x 85% = 21.25; 15.000001 x 85% = 12.75000085, rounded down.
        [(self.usdc, 3 * 21_250_000 + 2 * 12_750_000), (self.meme, 4 * MEME_AMOUNT), (self.stock, 2 * STOCK_AMOUNT)]
    }

    /// Armed and open with nothing free, and prices posted.
    pub fn tight() -> Self {
        let mut env = Self::configured();
        for (coin, amount) in env.needs() {
            env.fund(&coin, amount);
        }
        env.admin_send(&[gacha::open(&env.admin.pubkey(), &env.machine), env.armar_ix()]).unwrap();
        env.post(&env.meme.clone(), MEME_PRICE).unwrap();
        env.post(&env.stock.clone(), STOCK_PRICE).unwrap();
        env
    }

    /// `tight` plus free memecoins and stock.
    pub fn new() -> Self {
        let mut env = Self::tight();
        env.fund(&env.meme.clone(), 10_000_000_000_000);
        env.fund(&env.stock.clone(), 1_000_000_000);
        env
    }

    // ---------- sending ----------

    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Sent {
        self.svm.expire_blockhash();
        let tx = Transaction::new_signed_with_payer(ixs, Some(&signers[0].pubkey()), signers, self.svm.latest_blockhash());
        let sent = self.svm.send_transaction(tx).map_err(Box::new);
        self.check_reserves();
        sent
    }
    pub fn admin_send(&mut self, ixs: &[Instruction]) -> Sent {
        let admin = self.admin.insecure_clone();
        self.send(ixs, &[&admin])
    }

    /// Every vault covers its reserve, and the reserve is exactly what the unsettled units are owed,
    /// plus, for USDC, what backs the points held. The points held add up to that backing.
    /// Two cases move a unit's reserve apart from `settled`: a `cambiar` after the window settles
    /// without freeing (until `liberar`), and `liberar` on a live voucher frees without settling.
    pub fn check_reserves(&self) {
        let Some(mesa) = self.read::<desk::Mesa>(&self.mesa) else { return };
        let respaldo = match self.read::<desk::PuntosMesa>(&self.puntos_mesa()) {
            None => 0,
            Some(pm) => {
                let saldos: u64 = self.con_puntos.borrow().iter().filter_map(|p| self.puntos(p)).map(|p| p.saldo).sum();
                assert_eq!(pm.emitidos - pm.gastados, saldos, "points held are points credited minus spent");
                assert_eq!(pm.respaldo, saldos * pm.usdc_por_punto, "every point held is backed");
                pm.respaldo
            }
        };
        for coin in [self.usdc, self.meme, self.stock] {
            let Some(activo) = self.read::<desk::Activo>(&self.activo(&coin)) else { continue };
            let owed: u64 = mesa
                .tiers
                .iter()
                .map(|t| match t.kind {
                    TierKind::Physical { value } if coin.mint == mesa.usdc_mint => {
                        u64::from(t.cap - t.settled) * (value * u64::from(mesa.terms.vender_bps) / 10_000)
                    }
                    TierKind::Fungible { mint, amount } if coin.mint == mint => u64::from(t.cap - t.settled) * amount,
                    _ => 0,
                })
                .sum();
            let (mut tarde, mut libre) = (0u64, 0u64);
            let mut vistos = self.vistos.borrow().clone();
            vistos.sort_by_key(|v| v.asset);
            vistos.dedup_by_key(|v| v.asset);
            for v in vistos {
                let pull = self.svm.get_account(&v.pull).unwrap();
                let tier = mesa.tiers[usize::from(pull.data[173 + usize::from(v.index)])];
                let (mint, unit) = match tier.kind {
                    TierKind::Physical { value } => (mesa.usdc_mint, value * u64::from(mesa.terms.vender_bps) / 10_000),
                    TierKind::Fungible { mint, amount } => (mint, amount),
                    TierKind::Unset => continue,
                };
                if mint != coin.mint {
                    continue;
                }
                let closes = i64::from_le_bytes(pull.data[131..139].try_into().unwrap()) + i64::from(mesa.terms.window_secs);
                let recibo = self.read::<desk::Recibo>(&recibo_of(&v.asset));
                let freed = self.svm.get_account(&liberado_of(&v.asset)).is_some_and(|a| a.owner == desk::ID);
                let burned = self.svm.get_account(&v.asset).is_some_and(|a| a.data.len() == 1);
                match recibo {
                    Some(r) if r.exit == Exit::Cambiar && r.settled_at > closes && !freed && !self.de_antes.borrow().contains(&v.asset) => {
                        tarde += unit
                    }
                    None if freed && !burned => libre += unit,
                    _ => {}
                }
            }
            let owed = owed + tarde - libre;
            let points = if coin.mint == mesa.usdc_mint { respaldo } else { 0 };
            assert_eq!(activo.reserved, if mesa.armed { owed } else { 0 } + points, "reserved is what is owed");
            assert!(self.issuer_took || self.balance(&activo.vault) >= activo.reserved, "the vault covers its reserve");
        }
    }

    // ---------- reading ----------

    pub fn read<T: AccountDeserialize>(&self, at: &Pubkey) -> Option<T> {
        let a = self.svm.get_account(at).filter(|a| a.owner == desk::ID)?;
        Some(T::try_deserialize(&mut &a.data[..]).unwrap())
    }
    pub fn state(&self) -> desk::Mesa {
        self.read(&self.mesa).unwrap()
    }
    pub fn activo(&self, c: &Coin) -> Pubkey {
        pda(&[b"activo", self.mesa.as_ref(), c.mint.as_ref()])
    }
    pub fn vault(&self, c: &Coin) -> Pubkey {
        pda(&[b"vault", self.activo(c).as_ref()])
    }
    pub fn reserved(&self, c: &Coin) -> u64 {
        self.read::<desk::Activo>(&self.activo(c)).unwrap().reserved
    }
    pub fn balance(&self, token_account: &Pubkey) -> u64 {
        self.svm
            .get_account(token_account)
            .filter(|a| a.data.len() >= 165)
            .map_or(0, |a| StateWithExtensions::<t22::state::Account>::unpack(&a.data).unwrap().base.amount)
    }
    pub fn holds(&self, owner: &Pubkey, c: &Coin) -> u64 {
        self.balance(&ata(owner, c))
    }
    /// The voucher still exists and is `owner`'s, and no receipt does.
    pub fn intact(&self, v: &Vale, owner: &Pubkey) -> bool {
        let a = self.svm.get_account(&v.asset).unwrap();
        a.data.len() > 33 && a.data[1..33] == owner.to_bytes() && self.read::<desk::Recibo>(&recibo_of(&v.asset)).is_none()
    }
    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
    }
    pub fn warp(&mut self, secs: i64) {
        let mut clock: solana_clock::Clock = self.svm.get_sysvar();
        clock.unix_timestamp += secs;
        self.svm.set_sysvar(&clock);
    }

    // ---------- tokens ----------

    pub fn new_mint(&mut self, program: Pubkey, decimals: u8, extensions: &[ExtensionType]) -> Coin {
        let (mint, me) = (Keypair::new(), self.admin.pubkey());
        let m = mint.pubkey();
        let len = ExtensionType::try_calculate_account_len::<t22::state::Mint>(extensions).unwrap();
        let rent = self.svm.minimum_balance_for_rent_exemption(len);
        let mut ixs = vec![anchor_lang::solana_program::system_instruction::create_account(&me, &m, rent, len as u64, &program)];
        // With a default account state, the mint looks like a tokenized stock: its hook is empty.
        let hook = (!extensions.contains(&ExtensionType::DefaultAccountState)).then(Pubkey::new_unique);
        for e in extensions {
            ixs.push(
                match e {
                    ExtensionType::ScaledUiAmount => {
                        ext::scaled_ui_amount::instruction::initialize(&program, &m, Some(me), MULTIPLIER)
                    }
                    ExtensionType::Pausable => ext::pausable::instruction::initialize(&program, &m, &me),
                    ExtensionType::PermanentDelegate => t22::instruction::initialize_permanent_delegate(&program, &m, &me),
                    ExtensionType::MintCloseAuthority => {
                        t22::instruction::initialize_mint_close_authority(&program, &m, Some(&me))
                    }
                    ExtensionType::TransferFeeConfig => ext::transfer_fee::instruction::initialize_transfer_fee_config(
                        &program,
                        &m,
                        Some(&me),
                        Some(&me),
                        100,
                        1_000,
                    ),
                    ExtensionType::TransferHook => ext::transfer_hook::instruction::initialize(&program, &m, Some(me), hook),
                    ExtensionType::DefaultAccountState => {
                        ext::default_account_state::instruction::initialize_default_account_state(
                            &program,
                            &m,
                            &t22::state::AccountState::Initialized,
                        )
                    }
                    ExtensionType::ConfidentialTransferMint => {
                        ext::confidential_transfer::instruction::initialize_mint(&program, &m, Some(me), false, None)
                    }
                    other => panic!("no initialiser for {other:?}"),
                }
                .unwrap(),
            );
        }
        ixs.push(t22::instruction::initialize_mint2(&program, &m, &me, None, decimals).unwrap());
        let admin = self.admin.insecure_clone();
        self.send(&ixs, &[&admin, &mint]).unwrap();
        Coin { mint: m, program, decimals }
    }
    pub fn mint_to(&mut self, c: &Coin, owner: &Pubkey, amount: u64) {
        let me = self.admin.pubkey();
        let to = t22::instruction::mint_to(&c.program, &c.mint, &ata(owner, c), &me, &[], amount).unwrap();
        self.admin_send(&[create_ata(&me, owner, c), to]).unwrap();
    }
    /// `fondear` from the admin's own tokens.
    pub fn fund(&mut self, c: &Coin, amount: u64) {
        let me = self.admin.pubkey();
        self.mint_to(c, &me, amount);
        self.admin_send(&[self.fondear_ix(&me, c, amount)]).unwrap();
    }
    pub fn set_paused_mint(&mut self, c: &Coin, paused: bool) {
        let f = if paused { ext::pausable::instruction::pause } else { ext::pausable::instruction::resume };
        let i = f(&c.program, &c.mint, &self.admin.pubkey(), &[]).unwrap();
        self.admin_send(&[i]).unwrap();
    }
    pub fn set_multiplier(&mut self, c: &Coin, multiplier: f64, effective_at: i64) {
        let me = self.admin.pubkey();
        let i = ext::scaled_ui_amount::instruction::update_multiplier(&c.program, &c.mint, &me, &[], multiplier, effective_at)
            .unwrap();
        self.admin_send(&[i]).unwrap();
    }

    // ---------- players ----------

    pub fn player(&mut self) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 10 * SOL).unwrap();
        k
    }
    /// Buys a pack whose prizes are `tiers` and claims the first `claimed` of them.
    pub fn pack(&mut self, p: &Keypair, tiers: &[u8], claimed: u8) -> Vec<Vale> {
        let (player, machine) = (p.pubkey(), self.machine);
        let nonce = self
            .svm
            .get_account(&gacha::player_state(&machine, &player))
            .map_or(0, |a| u64::from_le_bytes(a.data[8..16].try_into().unwrap()));
        self.send(&[gacha::buy(&player, &machine, &self.seller, nonce, tiers.len() as u8, None)], &[p]).unwrap();
        let pull = gacha::pull(&machine, &player, nonce);
        let now = self.now();
        gacha::fulfil(&mut self.svm, &pull, tiers, now);
        for i in 0..claimed {
            self.send(&[gacha::claim(&player, &player, &machine, &pull, i)], &[p]).unwrap();
        }
        (0..tiers.len() as u8).map(|index| Vale { pull, index, asset: gacha::asset(&pull, index) }).collect()
    }
    /// A new player with one claimed voucher of `tier`.
    pub fn winner(&mut self, tier: u8) -> (Keypair, Vale) {
        let p = self.player();
        let v = self.pack(&p, &[tier], 1)[0];
        (p, v)
    }

    // ---------- the desk's instructions ----------

    pub fn init_mesa_ix(&self, authority: &Pubkey) -> Instruction {
        ix(
            desk::accounts::InitMesa {
                authority: *authority,
                machine: self.machine,
                usdc_mint: self.usdc.mint,
                mesa: self.mesa,
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::InitMesa { feeder: self.feeder.pubkey(), terms: TERMS },
        )
    }
    pub fn admin_accounts(&self) -> desk::accounts::AdminMesa {
        desk::accounts::AdminMesa { authority: self.admin.pubkey(), mesa: self.mesa }
    }
    pub fn set_tier_ix(&self, index: u8, kind: TierKind) -> Instruction {
        ix(self.admin_accounts(), desk::instruction::SetTier { index, kind })
    }
    pub fn terms_ix(&self, terms: Terms) -> Instruction {
        ix(self.admin_accounts(), desk::instruction::ConfigurarMesa { feeder: None, terms: Some(terms) })
    }
    pub fn pausar_ix(&self, paused: bool) -> Instruction {
        ix(self.admin_accounts(), desk::instruction::Pausar { paused })
    }
    pub fn registrar_ix(&self, c: &Coin, limits: Limits) -> Instruction {
        ix(
            desk::accounts::RegistrarActivo {
                authority: self.admin.pubkey(),
                mesa: self.mesa,
                mint: c.mint,
                activo: self.activo(c),
                vault: self.vault(c),
                token_program: c.program,
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::RegistrarActivo { mirrors: Pubkey::new_from_array([7; 32]), expo: -12, limits },
        )
    }
    pub fn limits_ix(&self, c: &Coin, limits: Limits) -> Instruction {
        ix(
            desk::accounts::ConfigurarActivo { authority: self.admin.pubkey(), mesa: self.mesa, activo: self.activo(c) },
            desk::instruction::ConfigurarActivo { limits },
        )
    }
    pub fn fondear_ix(&self, funder: &Pubkey, c: &Coin, amount: u64) -> Instruction {
        ix(
            desk::accounts::Fondear {
                funder: *funder,
                activo: self.activo(c),
                mint: c.mint,
                source: ata(funder, c),
                vault: self.vault(c),
                token_program: c.program,
            },
            desk::instruction::Fondear { amount },
        )
    }
    pub fn retirar_ix(&self, authority: &Pubkey, c: &Coin, amount: u64) -> Instruction {
        ix(
            desk::accounts::Retirar {
                authority: *authority,
                mesa: self.mesa,
                activo: self.activo(c),
                mint: c.mint,
                vault: self.vault(c),
                destination: ata(authority, c),
                token_program: c.program,
            },
            desk::instruction::Retirar { amount },
        )
    }
    pub fn armar_with(&self, coins: &[Coin]) -> Instruction {
        let mut i = ix(
            desk::accounts::Armar { authority: self.admin.pubkey(), mesa: self.mesa, machine: self.machine },
            desk::instruction::Armar {},
        );
        for c in coins {
            i.accounts.extend([AccountMeta::new(self.activo(c), false), AccountMeta::new_readonly(self.vault(c), false)]);
        }
        i
    }
    pub fn armar_ix(&self) -> Instruction {
        self.armar_with(&[self.usdc, self.meme, self.stock])
    }
    pub fn price(&self, c: &Coin, price: u64) -> Price {
        let m = if c.mint == self.stock.mint { MULTIPLIER } else { 1.0 };
        Price { price, reference: 0, liquidity_usd: 0, observed_at: self.now(), multiplier_bits: m.to_bits() }
    }
    pub fn post_ix(&self, feeder: &Pubkey, c: &Coin, price: Price) -> Instruction {
        ix(
            desk::accounts::PostPrice { feeder: *feeder, mesa: self.mesa, activo: self.activo(c), mint: c.mint },
            desk::instruction::PostPrice { price },
        )
    }
    pub fn post_raw(&mut self, c: &Coin, price: Price) -> Sent {
        let f = self.feeder.insecure_clone();
        self.send(&[self.post_ix(&f.pubkey(), c, price)], &[&f])
    }
    pub fn post(&mut self, c: &Coin, price: u64) -> Sent {
        self.post_raw(c, self.price(c, price))
    }
    fn salida(&self, owner: &Pubkey, v: &Vale, c: &Coin) -> desk::accounts::Salida {
        desk::accounts::Salida {
            owner: *owner,
            mesa: self.mesa,
            pull: v.pull,
            asset: v.asset,
            collection: gacha::collection(&self.machine),
            recibo: recibo_of(&v.asset),
            activo: self.activo(c),
            mint: c.mint,
            vault: self.vault(c),
            destination: ata(owner, c),
            mpl_core_program: gacha::CORE_ID,
            token_program: c.program,
            system_program: gacha::SYSTEM_ID,
        }
    }
    pub fn cobrar_ix(&self, owner: &Pubkey, v: &Vale, c: &Coin) -> Instruction {
        ix(self.salida(owner, v, c), desk::instruction::Cobrar { index: v.index })
    }
    pub fn vender_ix(&self, owner: &Pubkey, v: &Vale, c: &Coin, min_out: u64) -> Instruction {
        ix(self.salida(owner, v, c), desk::instruction::Vender { index: v.index, min_out })
    }
    pub fn cambiar_ix(&self, owner: &Pubkey, v: &Vale, c: &Coin, min_out: u64) -> Instruction {
        self.vistos.borrow_mut().push(*v);
        if self.build_anterior {
            self.de_antes.borrow_mut().push(v.asset);
        }
        ix(
            desk::accounts::Cambiar {
                owner: *owner,
                mesa: self.mesa,
                pull: v.pull,
                asset: v.asset,
                collection: gacha::collection(&self.machine),
                recibo: recibo_of(&v.asset),
                activo: self.activo(c),
                mint: c.mint,
                vault: self.vault(c),
                destination: ata(owner, c),
                usdc_activo: self.activo(&self.usdc),
                mpl_core_program: gacha::CORE_ID,
                token_program: c.program,
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::Cambiar { index: v.index, min_out },
        )
    }
    pub fn init_era(&mut self) {
        let me = self.admin.pubkey();
        let accounts = desk::accounts::InitEra { payer: me, era: pda(&[b"era"]), system_program: gacha::SYSTEM_ID };
        self.admin_send(&[ix(accounts, desk::instruction::InitEra {})]).unwrap();
    }
    /// `liberar` from the reserve of `c`.
    pub fn liberar_ix(&self, payer: &Pubkey, v: &Vale, c: &Coin) -> Instruction {
        self.vistos.borrow_mut().push(*v);
        ix(
            desk::accounts::Liberar {
                payer: *payer,
                mesa: self.mesa,
                era: pda(&[b"era"]),
                pull: v.pull,
                asset: v.asset,
                recibo: recibo_of(&v.asset),
                liberado: liberado_of(&v.asset),
                activo: self.activo(c),
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::Liberar { index: v.index },
        )
    }
    pub fn liberar(&mut self, payer: &Keypair, v: &Vale, c: &Coin) -> Sent {
        let i = self.liberar_ix(&payer.pubkey(), v, c);
        self.send(&[i], &[payer])
    }
    pub fn proponer_ix(&self, authority: &Pubkey, nueva: &Pubkey) -> Instruction {
        let accounts = desk::accounts::ProponerAutoridad {
            authority: *authority,
            mesa: self.mesa,
            traspaso: pda(&[b"traspaso", self.mesa.as_ref()]),
            system_program: gacha::SYSTEM_ID,
        };
        ix(accounts, desk::instruction::ProponerAutoridad { nueva: *nueva })
    }
    pub fn cancelar_ix(&self, authority: &Pubkey) -> Instruction {
        let accounts =
            desk::accounts::CancelarTraspaso { authority: *authority, mesa: self.mesa, traspaso: pda(&[b"traspaso", self.mesa.as_ref()]) };
        ix(accounts, desk::instruction::CancelarTraspaso {})
    }
    pub fn aceptar_ix(&self, nueva: &Pubkey, anterior: &Pubkey) -> Instruction {
        let accounts = desk::accounts::AceptarAutoridad {
            nueva: *nueva,
            mesa: self.mesa,
            traspaso: pda(&[b"traspaso", self.mesa.as_ref()]),
            anterior: *anterior,
        };
        ix(accounts, desk::instruction::AceptarAutoridad {})
    }
    /// An exit with the token account created first, as a client sends it.
    pub fn exit(&mut self, p: &Keypair, c: &Coin, exit: Instruction) -> Sent {
        let k = p.pubkey();
        self.send(&[create_ata(&k, &k, c), exit], &[p])
    }
    pub fn cobrar(&mut self, p: &Keypair, v: &Vale, c: &Coin) -> Sent {
        let i = self.cobrar_ix(&p.pubkey(), v, c);
        self.exit(p, c, i)
    }
    pub fn vender(&mut self, p: &Keypair, v: &Vale, min_out: u64) -> Sent {
        let c = self.usdc;
        let i = self.vender_ix(&p.pubkey(), v, &c, min_out);
        self.exit(p, &c, i)
    }
    pub fn cambiar(&mut self, p: &Keypair, v: &Vale, c: &Coin, min_out: u64) -> Sent {
        let i = self.cambiar_ix(&p.pubkey(), v, c, min_out);
        self.exit(p, c, i)
    }

    // ---------- points ----------

    pub fn puntos_mesa(&self) -> Pubkey {
        pda(&[b"puntos", self.mesa.as_ref()])
    }
    pub fn puntos_de(&self, player: &Pubkey) -> Pubkey {
        pda(&[b"puntos", self.mesa.as_ref(), player.as_ref()])
    }
    pub fn puntos(&self, player: &Pubkey) -> Option<desk::Puntos> {
        self.read(&self.puntos_de(player))
    }
    pub fn saldo(&self, player: &Pubkey) -> u64 {
        self.puntos(player).map_or(0, |p| p.saldo)
    }
    pub fn pm(&self) -> desk::PuntosMesa {
        self.read(&self.puntos_mesa()).unwrap()
    }
    fn anota(&self, player: &Pubkey) {
        let mut v = self.con_puntos.borrow_mut();
        if !v.contains(player) {
            v.push(*player);
        }
    }
    pub fn init_puntos_ix(&self, authority: &Pubkey, config: ConfigPuntos) -> Instruction {
        ix(
            desk::accounts::InitPuntos {
                authority: *authority,
                mesa: self.mesa,
                puntos_mesa: self.puntos_mesa(),
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::InitPuntos { usdc_por_punto: USDC_POR_PUNTO, config },
        )
    }
    pub fn configurar_puntos_ix(&self, authority: &Pubkey, config: ConfigPuntos) -> Instruction {
        ix(
            desk::accounts::ConfigurarPuntos { authority: *authority, mesa: self.mesa, puntos_mesa: self.puntos_mesa() },
            desk::instruction::ConfigurarPuntos { config },
        )
    }
    /// Points with `config` and `libre` of free USDC to back them.
    pub fn con_puntos(&mut self, config: ConfigPuntos, libre: u64) {
        let me = self.admin.pubkey();
        self.admin_send(&[self.init_puntos_ix(&me, config)]).unwrap();
        if libre > 0 {
            self.fund(&self.usdc.clone(), libre);
        }
    }
    /// Credits the receipt of `v`, whose owner is `owner`, paid by `payer`.
    pub fn acreditar_ix(&self, payer: &Pubkey, owner: &Pubkey, v: &Vale) -> Instruction {
        self.anota(owner);
        let recibo = recibo_of(&v.asset);
        ix(
            desk::accounts::Acreditar {
                payer: *payer,
                mesa: self.mesa,
                puntos_mesa: self.puntos_mesa(),
                recibo,
                acreditado: pda(&[b"acreditado", recibo.as_ref()]),
                puntos: self.puntos_de(owner),
                usdc_activo: self.activo(&self.usdc),
                vault: self.vault(&self.usdc),
                system_program: gacha::SYSTEM_ID,
            },
            desk::instruction::Acreditar {},
        )
    }
    pub fn acreditar(&mut self, p: &Keypair, v: &Vale) -> Sent {
        let i = self.acreditar_ix(&p.pubkey(), &p.pubkey(), v);
        self.send(&[i], &[p])
    }
    pub fn boost_ix(&self, player: &Pubkey) -> Instruction {
        self.anota(player);
        ix(
            desk::accounts::ComprarBoost {
                player: *player,
                mesa: self.mesa,
                puntos_mesa: self.puntos_mesa(),
                puntos: self.puntos_de(player),
                usdc_activo: self.activo(&self.usdc),
            },
            desk::instruction::ComprarBoost {},
        )
    }
    pub fn next_nonce(&self, player: &Pubkey) -> u64 {
        self.svm
            .get_account(&gacha::player_state(&self.machine, player))
            .map_or(0, |a| u64::from_le_bytes(a.data[8..16].try_into().unwrap()))
    }
    /// The seller's USDC account, created if needed.
    pub fn seller_usdc(&mut self) -> Pubkey {
        let (me, seller, usdc) = (self.admin.pubkey(), self.seller, self.usdc);
        self.admin_send(&[create_ata(&me, &seller, &usdc)]).unwrap();
        ata(&seller, &usdc)
    }
    pub fn tirar_accounts(&self, player: &Pubkey) -> desk::accounts::TirarConPuntos {
        self.anota(player);
        let nonce = self.next_nonce(player);
        desk::accounts::TirarConPuntos {
            player: *player,
            mesa: self.mesa,
            puntos_mesa: self.puntos_mesa(),
            puntos: self.puntos_de(player),
            usdc_activo: self.activo(&self.usdc),
            mint: self.usdc.mint,
            vault: self.vault(&self.usdc),
            player_usdc: ata(player, &self.usdc),
            machine: self.machine,
            player_state: gacha::player_state(&self.machine, player),
            pull: gacha::pull(&self.machine, player, nonce),
            seller: self.seller,
            seller_usdc: ata(&self.seller, &self.usdc),
            gacha_program: gacha::GACHA_ID,
            token_program: TOKEN,
            system_program: gacha::SYSTEM_ID,
        }
    }
    pub fn tirar_ix(&self, player: &Pubkey, count: u8) -> Instruction {
        ix(self.tirar_accounts(player), desk::instruction::TirarConPuntos { count })
    }
    /// A pack paid with points, her USDC account created first, as a client sends it.
    pub fn tirar(&mut self, p: &Keypair, count: u8) -> Sent {
        self.seller_usdc();
        let (k, usdc) = (p.pubkey(), self.usdc);
        let i = self.tirar_ix(&k, count);
        self.send(&[create_ata(&k, &k, &usdc), i], &[p])
    }
}
