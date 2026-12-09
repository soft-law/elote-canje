//! The gacha offsets the desk reads, against the gacha's IDL and against accounts its binary wrote.
mod common;
use common::*;
use elote_canje::gacha as at;
use serde_json::Value;

/// Size of a type, with a `Vec` counted as its length prefix plus `MAX_TIERS` items (how the gacha
/// always stores its only one).
fn size(idl: &Value, ty: &Value) -> usize {
    if let Some(s) = ty.as_str() {
        return match s {
            "bool" | "u8" | "i8" => 1,
            "u32" => 4,
            "u64" | "i64" => 8,
            "pubkey" => 32,
            other => panic!("{other}"),
        };
    }
    if let Some(a) = ty.get("array") {
        return size(idl, &a[0]) * a[1].as_u64().unwrap() as usize;
    }
    if let Some(v) = ty.get("vec") {
        return 4 + 6 * size(idl, v);
    }
    let name = ty["defined"]["name"].as_str().unwrap();
    let t = idl["types"].as_array().unwrap().iter().find(|t| t["name"] == name).unwrap();
    match t["type"]["kind"].as_str().unwrap() {
        "enum" => 1,
        _ => t["type"]["fields"].as_array().unwrap().iter().map(|f| size(idl, &f["type"])).sum(),
    }
}

/// Offset of `field` in account `name`; with "" the account's length.
fn offset(idl: &Value, name: &str, field: &str) -> usize {
    let t = idl["types"].as_array().unwrap().iter().find(|t| t["name"] == name).unwrap();
    let fields = t["type"]["fields"].as_array().unwrap();
    let before = fields.iter().take_while(|f| f["name"] != field);
    8 + before.map(|f| size(idl, &f["type"])).sum::<usize>()
}

#[test]
fn the_offsets_match_the_gachas_idl() {
    let idl: Value = serde_json::from_slice(&gacha::file("idl/tequila_gacha.json")).unwrap();
    assert_eq!(idl["address"], at::GACHA_ID.to_string());
    let of = |a: &str, f: &str| offset(&idl, a, f);
    assert_eq!(of("Machine", ""), at::MACHINE_LEN);
    assert_eq!(of("Machine", "authority"), at::MACHINE_AUTHORITY);
    assert_eq!(of("Machine", "collection"), at::MACHINE_COLLECTION);
    assert_eq!(of("Machine", "status"), at::MACHINE_STATUS);
    assert_eq!(of("Machine", "tier_count"), at::MACHINE_TIER_COUNT);
    assert_eq!(of("Machine", "tiers") + 4, at::MACHINE_TIERS);
    assert_eq!(of("Tier", "cap"), 8, "cap is a tier's first field");
    assert_eq!(of("Tier", "") - 8, at::MACHINE_TIER_LEN);
    assert_eq!(of("Pull", ""), at::PULL_LEN);
    assert_eq!(of("Pull", "machine"), at::PULL_MACHINE);
    assert_eq!(of("Pull", "player"), at::PULL_PLAYER);
    assert_eq!(of("Pull", "nonce"), at::PULL_NONCE);
    assert_eq!(of("Pull", "bump"), at::PULL_BUMP);
    assert_eq!(of("Pull", "status"), 80);
    assert_eq!(of("Pull", "fulfilled_at"), at::PULL_FULFILLED_AT);
    assert_eq!(of("Pull", "count"), 171);
    assert_eq!(of("Pull", "claimed"), at::PULL_CLAIMED);
    assert_eq!(of("Pull", "tiers"), at::PULL_TIERS);
    assert_eq!(of("Pull", "allocations"), 179);
    assert_eq!(gacha::disc("account", "Machine"), at::MACHINE_DISCRIMINATOR);
    assert_eq!(gacha::disc("account", "Pull"), at::PULL_DISCRIMINATOR);
}

#[test]
fn the_offsets_match_what_the_binary_writes() {
    let mut env = Env::new();
    let p = env.player();
    let vales = env.pack(&p, &[BOTTLE, STOCK, MEME], 2);
    let m = env.svm.get_account(&env.machine).unwrap().data;
    assert_eq!(m.len(), at::MACHINE_LEN);
    assert_eq!(m[8..40], env.admin.pubkey().to_bytes());
    assert_eq!(m[72..104], gacha::collection(&env.machine).to_bytes());
    assert_eq!((m[152], m[189]), (1, 4), "open, four tiers");
    for (i, cap) in CAPS.iter().enumerate() {
        let t = 194 + 168 * i;
        assert_eq!(m[t..t + 4], cap.to_le_bytes());
        assert_eq!(m[t + 4..t + 8], u32::from(i == 1 || i == 2).to_le_bytes(), "assigned");
        assert_eq!(&m[t + 8..t + 15], format!("nivel-{i}").as_bytes());
    }
    let d = env.svm.get_account(&vales[0].pull).unwrap().data;
    assert_eq!(d.len(), at::PULL_LEN);
    assert_eq!(d[8..40], env.machine.to_bytes());
    assert_eq!(d[40..72], p.pubkey().to_bytes());
    assert_eq!((d[171], d[172]), (3, 2), "count, claimed");
    assert_eq!(d[72..80], 0u64.to_le_bytes(), "nonce");
    let seeds: [&[u8]; 4] = [b"pull", &d[8..40], &d[40..72], &d[72..80]];
    assert_eq!(Pubkey::find_program_address(&seeds, &at::GACHA_ID), (vales[0].pull, d[199]), "address and bump");
    assert_eq!(d[179..183], 1u32.to_le_bytes(), "allocation of the first prize");
    let names: Vec<_> = vales[..2].iter().map(|v| gacha::asset_name(&env.svm.get_account(&v.asset).unwrap().data)).collect();
    assert_eq!(names, ["nivel-1 #1", "nivel-2 #1"], "claim read the tiers where the desk does");
}

/// `tirar_con_puntos` calls `buy_pull` with bytes laid out by hand: its discriminator, `Currency::Usdc`
/// and its accounts' order and roles, against the IDL.
#[test]
fn buy_pull_is_called_as_the_gachas_idl_says() {
    let idl: Value = serde_json::from_slice(&gacha::file("idl/tequila_gacha.json")).unwrap();
    let ix = idl["instructions"].as_array().unwrap().iter().find(|i| i["name"] == "buy_pull").unwrap();
    let disc: Vec<u8> = ix["discriminator"].as_array().unwrap().iter().map(|b| b.as_u64().unwrap() as u8).collect();
    assert_eq!(disc, at::BUY_PULL_DISCRIMINATOR);
    assert_eq!(gacha::disc("global", "buy_pull"), at::BUY_PULL_DISCRIMINATOR);
    let args: Vec<_> = ix["args"].as_array().unwrap().iter().map(|a| (a["name"].as_str().unwrap(), a["type"].to_string())).collect();
    assert_eq!(args, [("currency", r#"{"defined":{"name":"Currency"}}"#.into()), ("count", r#""u8""#.into()), ("max_price_total", r#""u64""#.into())]);
    let currency = idl["types"].as_array().unwrap().iter().find(|t| t["name"] == "Currency").unwrap();
    assert_eq!(currency["type"]["variants"][usize::from(at::CURRENCY_USDC)]["name"], "Usdc");
    let accounts: Vec<_> = ix["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| (a["name"].as_str().unwrap(), a["writable"] == true, a["signer"] == true))
        .collect();
    assert_eq!(
        accounts,
        [
            ("player", true, true),
            ("machine", true, false),
            ("player_state", true, false),
            ("pull", true, false),
            ("seller", true, false),
            ("system_program", false, false),
            ("player_usdc", true, false),
            ("seller_usdc", true, false),
            ("usdc_mint", false, false),
            ("token_program", false, false),
        ],
        "the order and roles in gacha::buy_pull"
    );
    assert_eq!(at::PACK_COUNTS, [1, 3, 5]);
}
