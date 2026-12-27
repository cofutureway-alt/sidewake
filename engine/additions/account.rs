//! What the portal shows about a team's Apple account.
use std::path::Path;

use isideload::dev::{
    app_ids::{AppId, AppIdsApi},
    certificates::{CertificatesApi, DevelopmentCertificate},
    developer_session::DeveloperSession,
    device_type::DeveloperDeviceType,
    teams::DeveloperTeam,
};

use crate::apple::{load_account, open_session, pick_team};

/// Full list of App IDs with both quotas (`max` and `available`):
/// present on free accounts, absent on developer accounts.
async fn app_ids_with_limits(
    sess: &mut DeveloperSession,
    team: &DeveloperTeam,
) -> Result<(Vec<AppId>, Option<u64>, Option<i64>), String> {
    let response = sess
        .list_app_ids(team, DeveloperDeviceType::Ios)
        .await
        .map_err(|e| e.to_string())?;
    Ok((
        response.app_ids,
        response.max_quantity,
        response.available_quantity,
    ))
}

/// Development certificates registered on the team.
async fn development_certs(
    sess: &mut DeveloperSession,
    team: &DeveloperTeam,
) -> Result<Vec<DevelopmentCertificate>, String> {
    sess.list_all_development_certs(team, DeveloperDeviceType::Ios)
        .await
        .map_err(|e| e.to_string())
}

/// Team, App IDs with quotas and development certificates, as JSON that never contains
/// passwords, tokens or private keys.
pub async fn account_overview(dir: &Path) -> Result<serde_json::Value, String> {
    let acc = load_account(dir)?;
    let mut sess = open_session(dir, &acc.apple_id, &acc.password).await?;
    let team = pick_team(&mut sess, acc.team_id.as_deref(), false).await?;
    let (ids, max_quantity, available_quantity) = app_ids_with_limits(&mut sess, &team).await?;
    let certs = development_certs(&mut sess, &team).await?;
    let kind = if max_quantity.is_some() {
        "free"
    } else {
        "developer"
    };
    Ok(serde_json::json!({
        "team": {
            "id": team.team_id,
            "name": team.name,
            "type": team.r#type,
            "status": team.status,
        },
        "account_kind": kind,
        "app_ids": {
            "max": max_quantity,
            "available": available_quantity,
            "items": ids
                .iter()
                .map(|a| serde_json::json!({
                    "identifier": a.identifier,
                    "name": a.name,
                    "expires": a.expiration_date.map(|d| d.to_xml_format()),
                }))
                .collect::<Vec<_>>(),
        },
        "certificates": certs
            .iter()
            .map(|c| serde_json::json!({
                "serial": c.serial_number,
                "name": c.name,
                "machine_name": c.machine_name,
                "expires": c.expiration_date.map(|d| d.to_xml_format()),
            }))
            .collect::<Vec<_>>(),
    }))
}
