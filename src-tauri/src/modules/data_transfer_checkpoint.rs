use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

static IMPORT_CHECKPOINT_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImportCheckpoint {
    version: u8,
    revision: u32,
    digest: String,
    include_accounts: bool,
    include_config: bool,
    completed: BTreeMap<String, u32>,
    pending: Option<String>,
    finished: bool,
}

fn is_account_platform(platform: &str) -> bool {
    matches!(
        platform,
        "antigravity"
            | "codex"
            | "zed"
            | "github-copilot"
            | "windsurf"
            | "kiro"
            | "cursor"
            | "gemini"
            | "codebuddy"
            | "codebuddy_cn"
            | "qoder"
            | "trae"
            | "workbuddy"
    )
}

fn valid_import_step(step: &str, receipt: u32, checkpoint: &ImportCheckpoint) -> bool {
    let parts: Vec<_> = step.split(':').collect();
    match parts.as_slice() {
        ["account", "zed", "selection"] => checkpoint.include_accounts && receipt == 0,
        ["account", platform, position] => {
            checkpoint.include_accounts
                && is_account_platform(platform)
                && position
                    .parse::<u32>()
                    .is_ok_and(|index| index > 0 && index.to_string() == *position)
        }
        ["config", "instances", platform] => {
            checkpoint.include_config
                && is_account_platform(platform)
                && *platform != "zed"
                && receipt == 0
        }
        ["config", "userSettings"] => checkpoint.include_config && receipt <= 1,
        ["config", "autoLaunch"
        | "modelGroups"
        | "accountGroups"
        | "codexGroups"
        | "modelProviders"
        | "antigravityEnabled"
        | "antigravityTasks"
        | "antigravityScheduler"
        | "antigravityVersion"
        | "codexRuntime"
        | "codexTasks"
        | "refreshInterval"] => checkpoint.include_config && receipt == 0,
        _ => false,
    }
}

fn valid_import_checkpoint(checkpoint: &ImportCheckpoint) -> bool {
    checkpoint.version == 1
        && checkpoint.revision > 0
        && checkpoint.digest.len() == 64
        && checkpoint
            .digest
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && (checkpoint.include_accounts || checkpoint.include_config)
        && checkpoint
            .completed
            .iter()
            .all(|(step, receipt)| valid_import_step(step, *receipt, checkpoint))
        && checkpoint.pending.as_ref().map_or(true, |step| {
            !checkpoint.finished
                && !checkpoint.completed.contains_key(step)
                && valid_import_step(step, 0, checkpoint)
        })
}

pub fn read(path: &Path) -> Result<Option<ImportCheckpoint>, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("transfer_checkpoint_unavailable".into()),
    };
    let checkpoint = serde_json::from_slice(&bytes).map_err(|_| "transfer_checkpoint_invalid")?;
    if !valid_import_checkpoint(&checkpoint) {
        return Err("transfer_checkpoint_invalid".into());
    }
    Ok(Some(checkpoint))
}

pub fn digest(content: &str) -> String {
    format!("{:x}", Sha256::digest(content.as_bytes()))
}

fn valid_transition(current: Option<&ImportCheckpoint>, next: &ImportCheckpoint) -> bool {
    let Some(current) = current.filter(|item| !item.finished) else {
        return next.completed.is_empty() && next.pending.is_none() && !next.finished;
    };
    if next.digest != current.digest
        || next.include_accounts != current.include_accounts
        || next.include_config != current.include_config
    {
        return false;
    }
    let Some(pending) = current.pending.as_ref() else {
        return next.completed == current.completed;
    };
    !next.finished
        && next.pending.is_none()
        && (next.completed == current.completed
            || (next.completed.len() == current.completed.len() + 1
                && next.completed.contains_key(pending)
                && current
                    .completed
                    .iter()
                    .all(|(step, receipt)| next.completed.get(step) == Some(receipt))))
}

pub fn compare_and_set(
    path: &Path,
    expected: Option<ImportCheckpoint>,
    checkpoint: Option<ImportCheckpoint>,
) -> Result<(), String> {
    let _lock = IMPORT_CHECKPOINT_LOCK
        .lock()
        .map_err(|_| "transfer_checkpoint_unavailable")?;
    let current = read(path)?;
    if current != expected {
        return Err("transfer_checkpoint_changed".into());
    }
    match checkpoint {
        Some(checkpoint)
            if valid_import_checkpoint(&checkpoint)
                && valid_transition(current.as_ref(), &checkpoint)
                && current
                    .as_ref()
                    .map_or(0, |item| item.revision)
                    .checked_add(1)
                    == Some(checkpoint.revision) =>
        {
            let bytes =
                serde_json::to_vec(&checkpoint).map_err(|_| "transfer_checkpoint_invalid")?;
            super::atomic_write::write_bytes_atomic(path, &bytes)
                .map_err(|_| "transfer_checkpoint_unavailable".into())
        }
        Some(_) => Err("transfer_checkpoint_invalid".into()),
        None if current.as_ref().is_some_and(|item| {
            !item.finished && (item.pending.is_some() || !item.completed.is_empty())
        }) =>
        {
            Err("transfer_checkpoint_pending".into())
        }
        None if current.is_some() => {
            fs::remove_file(path).map_err(|_| "transfer_checkpoint_unavailable".into())
        }
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_checkpoint_path(check: impl FnOnce(&Path)) {
        let dir = std::env::temp_dir().join(format!(
            "cockpit-import-checkpoint-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir_all(&dir).unwrap();
        check(&dir.join("checkpoint.json"));
        fs::remove_dir_all(dir).unwrap();
    }

    fn empty_checkpoint() -> ImportCheckpoint {
        ImportCheckpoint {
            version: 1,
            revision: 1,
            digest: digest("synthetic source"),
            include_accounts: true,
            include_config: true,
            completed: BTreeMap::new(),
            pending: None,
            finished: false,
        }
    }

    #[test]
    fn pending_and_completed_steps_round_trip_through_the_disk() {
        with_checkpoint_path(|path| {
            let first = empty_checkpoint();
            compare_and_set(path, None, Some(first.clone())).unwrap();
            let mut pending = first.clone();
            pending.revision += 1;
            pending.pending = Some("account:antigravity:1".into());
            compare_and_set(path, Some(first), Some(pending.clone())).unwrap();
            assert_eq!(read(path).unwrap(), Some(pending.clone()));

            let mut applied = pending.clone();
            applied.revision += 1;
            applied.completed.insert(applied.pending.take().unwrap(), 1);
            compare_and_set(path, Some(pending), Some(applied.clone())).unwrap();
            assert_eq!(read(path).unwrap(), Some(applied.clone()));
            assert_eq!(
                compare_and_set(path, Some(applied.clone()), None).unwrap_err(),
                "transfer_checkpoint_pending"
            );

            let mut finished = applied.clone();
            finished.revision += 1;
            finished.finished = true;
            compare_and_set(path, Some(applied), Some(finished.clone())).unwrap();
            assert_eq!(read(path).unwrap(), Some(finished.clone()));
            compare_and_set(path, Some(finished), None).unwrap();
            assert_eq!(read(path).unwrap(), None);
        });
    }

    #[test]
    fn stale_or_unrelated_updates_cannot_replace_pending_steps() {
        with_checkpoint_path(|path| {
            let first = empty_checkpoint();
            compare_and_set(path, None, Some(first.clone())).unwrap();
            let mut pending = first.clone();
            pending.revision += 1;
            pending.pending = Some("account:zed:selection".into());
            compare_and_set(path, Some(first.clone()), Some(pending.clone())).unwrap();
            assert_eq!(
                compare_and_set(path, Some(first), None).unwrap_err(),
                "transfer_checkpoint_changed"
            );
            assert_eq!(
                compare_and_set(path, Some(pending.clone()), None).unwrap_err(),
                "transfer_checkpoint_pending"
            );

            let mut unrelated = pending.clone();
            unrelated.revision += 1;
            unrelated.pending = None;
            unrelated.digest = digest("different synthetic source");
            assert_eq!(
                compare_and_set(path, Some(pending.clone()), Some(unrelated)).unwrap_err(),
                "transfer_checkpoint_invalid"
            );
            assert_eq!(read(path).unwrap(), Some(pending));
        });
    }

    #[test]
    fn only_known_step_identifiers_and_scalar_receipts_are_accepted() {
        with_checkpoint_path(|path| {
            let first = empty_checkpoint();
            compare_and_set(path, None, Some(first.clone())).unwrap();
            let mut invalid = first.clone();
            invalid.revision += 1;
            invalid.pending = Some("account:codex:person@example.invalid".into());
            assert_eq!(
                compare_and_set(path, Some(first.clone()), Some(invalid)).unwrap_err(),
                "transfer_checkpoint_invalid"
            );
            assert_eq!(read(path).unwrap(), Some(first));

            fs::write(path, b"{corrupted}").unwrap();
            assert_eq!(
                compare_and_set(path, None, Some(empty_checkpoint())).unwrap_err(),
                "transfer_checkpoint_invalid"
            );
            assert_eq!(fs::read(path).unwrap(), b"{corrupted}");
        });
    }

    #[test]
    fn digest_uses_exact_utf8_input() {
        assert_eq!(
            digest("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_ne!(digest("abc"), digest("abc\n"));
    }
}
