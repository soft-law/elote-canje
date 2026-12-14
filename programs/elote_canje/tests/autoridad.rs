//! The desk's authority changes hands in two steps.
mod common;
use common::*;

#[test]
fn the_desk_changes_authority_only_when_the_proposed_key_accepts() {
    let mut env = Env::new();
    let admin = env.admin.pubkey();
    let (next, thief) = (env.player(), env.player());
    refused(env.send(&[env.proponer_ix(&thief.pubkey(), &thief.pubkey())], &[&thief]), E::NotAuthority);
    refused(env.admin_send(&[env.proponer_ix(&admin, &Pubkey::default())]), E::InvalidConfig);
    env.admin_send(&[env.proponer_ix(&admin, &next.pubkey())]).unwrap();
    assert_eq!(env.state().authority, admin, "nothing changes on the proposal");
    refused(env.send(&[env.aceptar_ix(&thief.pubkey(), &admin)], &[&thief]), E::NotAuthority);
    // The rent of the proposal goes back to the authority that paid it, to nobody else.
    refused(env.send(&[env.aceptar_ix(&next.pubkey(), &thief.pubkey())], &[&next]), E::NotAuthority);
    let before = env.svm.get_balance(&admin).unwrap();
    env.send(&[env.aceptar_ix(&next.pubkey(), &admin)], &[&next]).unwrap();
    assert!(env.svm.get_balance(&admin).unwrap() > before);
    assert_eq!(env.state().authority, next.pubkey());
    refused(env.admin_send(&[env.pausar_ix(true)]), E::NotAuthority);
    let mut pausar = env.pausar_ix(true);
    pausar.accounts[0].pubkey = next.pubkey();
    env.send(&[pausar], &[&next]).unwrap();
    assert!(env.state().paused);
    assert!(env.send(&[env.aceptar_ix(&next.pubkey(), &next.pubkey())], &[&next]).is_err(), "the proposal is spent");
}

#[test]
fn a_proposal_can_be_withdrawn_and_made_again() {
    let mut env = Env::new();
    let admin = env.admin.pubkey();
    let (wrong, right) = (env.player(), env.player());
    env.admin_send(&[env.proponer_ix(&admin, &wrong.pubkey())]).unwrap();
    assert!(env.admin_send(&[env.proponer_ix(&admin, &right.pubkey())]).is_err(), "one at a time");
    refused(env.send(&[env.cancelar_ix(&wrong.pubkey())], &[&wrong]), E::NotAuthority);
    env.admin_send(&[env.cancelar_ix(&admin), env.proponer_ix(&admin, &right.pubkey())]).unwrap();
    assert!(env.send(&[env.aceptar_ix(&wrong.pubkey(), &admin)], &[&wrong]).is_err());
    env.send(&[env.aceptar_ix(&right.pubkey(), &admin)], &[&right]).unwrap();
    assert_eq!(env.state().authority, right.pubkey());
}
