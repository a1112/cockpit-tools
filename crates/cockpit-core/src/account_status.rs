use std::fs::OpenOptions;
use std::io::{self, BufReader};

use serde::{de::DeserializeOwned, Serialize};
use sha2::{Digest, Sha256};

use crate::models::{
    cursor::CursorAccountIndex, gemini::GeminiAccountIndex,
    github_copilot::GitHubCopilotAccountIndex,
};
use crate::modules::{account, cursor_account, gemini_account, github_copilot_account};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountPlatform {
    Cursor,
    Gemini,
    Copilot,
}

impl AccountPlatform {
    fn name(self) -> &'static str {
        match self {
            Self::Cursor => "cursor",
            Self::Gemini => "gemini",
            Self::Copilot => "copilot",
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RedactedAccount {
    pub account_ref: String,
    pub plan: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StatusReadError {
    AccessDenied,
    StoreUnavailable,
    InvalidStore,
}

impl From<io::Error> for StatusReadError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::PermissionDenied => Self::AccessDenied,
            _ => Self::StoreUnavailable,
        }
    }
}

/// Read local index metadata without creating directories, repairing indexes or loading credentials.
pub fn read_accounts(platform: AccountPlatform) -> Result<Vec<RedactedAccount>, StatusReadError> {
    match platform {
        AccountPlatform::Cursor => {
            let index: CursorAccountIndex = read_index(cursor_account::ACCOUNTS_INDEX_FILE)?;
            Ok(index
                .accounts
                .into_iter()
                .map(|row| redact(platform, &row.id, row.membership_type.as_deref()))
                .collect())
        }
        AccountPlatform::Gemini => {
            let index: GeminiAccountIndex = read_index(gemini_account::ACCOUNTS_INDEX_FILE)?;
            Ok(index
                .accounts
                .into_iter()
                .map(|row| redact(platform, &row.id, row.plan_name.as_deref()))
                .collect())
        }
        AccountPlatform::Copilot => {
            let index: GitHubCopilotAccountIndex =
                read_index(github_copilot_account::ACCOUNTS_INDEX_FILE)?;
            Ok(index
                .accounts
                .into_iter()
                .map(|row| redact(platform, &row.id, row.copilot_plan.as_deref()))
                .collect())
        }
    }
}

fn read_index<T: DeserializeOwned + Default>(name: &str) -> Result<T, StatusReadError> {
    let path = account::data_dir_path()
        .map_err(|_| StatusReadError::StoreUnavailable)?
        .join(name);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(T::default()),
        Err(error) => return Err(error.into()),
    };
    let metadata = file.metadata()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // Use the identity of the running process and check the opened file, including symlink targets.
        if metadata.uid() != unsafe { libc::geteuid() } {
            return Err(StatusReadError::AccessDenied);
        }
    }
    if !metadata.is_file() {
        return Err(StatusReadError::InvalidStore);
    }
    serde_json::from_reader(BufReader::new(file)).map_err(|error| {
        error
            .io_error_kind()
            .map_or(StatusReadError::InvalidStore, |kind| {
                io::Error::from(kind).into()
            })
    })
}

fn redact(platform: AccountPlatform, id: &str, plan: Option<&str>) -> RedactedAccount {
    let mut reference = Sha256::new();
    reference.update(b"cockpit-tools/account-status/v1\0");
    reference.update(platform.name());
    reference.update(b"\0");
    reference.update(id);

    let plan = plan.map(|value| value.trim().to_ascii_lowercase());
    let plan = match plan.as_deref() {
        Some("free" | "free-tier" | "standard-tier" | "free_limited") => Some("free"),
        Some("free_trial") => Some("free_trial"),
        Some("pro" | "pro_student" | "g1-pro-tier" | "google ai pro") => Some("pro"),
        Some("pro+" | "pro_plus" | "pro plus" | "pro-plus" | "proplus" | "individual_pro") => {
            Some("pro_plus")
        }
        Some("ultra" | "g1-ultra-tier" | "google ai ultra") => Some("ultra"),
        Some("teams" | "team" | "business") => Some("business"),
        Some("enterprise") => Some("enterprise"),
        Some("individual") => Some("individual"),
        _ => None,
    };
    RedactedAccount {
        account_ref: format!("{:x}", reference.finalize()),
        plan,
    }
}
