use std::io::{self, Write};
use std::process::ExitCode;

use clap::ValueEnum;
use cockpit_core::account_status::{self, AccountPlatform, RedactedAccount, StatusReadError};
use serde::Serialize;

pub const API_VERSION: u32 = 1;
const SCHEMA: &str = "cockpit-tools.account-status";

#[derive(Clone, Copy, ValueEnum, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    List,
    Switch,
    Quota,
}

#[derive(Serialize)]
struct Capabilities {
    list: bool,
    switch: bool,
    quota: bool,
}

impl Capabilities {
    fn for_platform(platform: AccountPlatform) -> Self {
        Self {
            list: true,
            switch: matches!(platform, AccountPlatform::Cursor | AccountPlatform::Gemini),
            quota: false,
        }
    }

    fn supports(&self, capability: Capability) -> bool {
        match capability {
            Capability::List => self.list,
            Capability::Switch => self.switch,
            Capability::Quota => self.quota,
        }
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum ErrorCode {
    UnsupportedVersion,
    UnsupportedPlatform,
    UnsupportedOperation,
    AccessDenied,
    StoreUnavailable,
    InvalidStore,
}

impl ErrorCode {
    fn message(self) -> &'static str {
        match self {
            Self::UnsupportedVersion => "This CLI supports account status API version 1.",
            Self::UnsupportedPlatform => {
                "Account status is unavailable for the requested platform."
            }
            Self::UnsupportedOperation => "The requested capability is unavailable in this CLI.",
            Self::AccessDenied => "The local account index is not accessible to this user.",
            Self::StoreUnavailable => "The local account index could not be read.",
            Self::InvalidStore => "The local account index has an invalid format.",
        }
    }

    fn exit_code(self) -> u8 {
        match self {
            Self::UnsupportedVersion | Self::UnsupportedPlatform | Self::UnsupportedOperation => 2,
            Self::AccessDenied => 3,
            Self::StoreUnavailable | Self::InvalidStore => 4,
        }
    }
}

impl From<StatusReadError> for ErrorCode {
    fn from(value: StatusReadError) -> Self {
        match value {
            StatusReadError::AccessDenied => Self::AccessDenied,
            StatusReadError::StoreUnavailable => Self::StoreUnavailable,
            StatusReadError::InvalidStore => Self::InvalidStore,
        }
    }
}

#[derive(Serialize)]
struct StatusError {
    code: ErrorCode,
    message: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    capability: Option<Capability>,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum Payload {
    Ok {
        platform: AccountPlatform,
        capabilities: Capabilities,
        accounts: Vec<RedactedAccount>,
    },
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        platform: Option<AccountPlatform>,
        error: StatusError,
    },
}

impl Payload {
    fn error(
        code: ErrorCode,
        platform: Option<AccountPlatform>,
        capability: Option<Capability>,
    ) -> Self {
        Self::Error {
            platform,
            error: StatusError {
                code,
                message: code.message(),
                capability,
            },
        }
    }
}

#[derive(Serialize)]
struct Response {
    schema: &'static str,
    api_version: u32,
    #[serde(flatten)]
    payload: Payload,
}

fn account_status(platform: &str, version: u32, require: Option<Capability>) -> Payload {
    if version != API_VERSION {
        return Payload::error(ErrorCode::UnsupportedVersion, None, None);
    }
    let platform = match platform.to_ascii_lowercase().as_str() {
        "cursor" => AccountPlatform::Cursor,
        "gemini" => AccountPlatform::Gemini,
        "copilot" | "github_copilot" | "github-copilot" => AccountPlatform::Copilot,
        _ => return Payload::error(ErrorCode::UnsupportedPlatform, None, None),
    };
    let capabilities = Capabilities::for_platform(platform);
    if let Some(capability) = require.filter(|capability| !capabilities.supports(*capability)) {
        return Payload::error(
            ErrorCode::UnsupportedOperation,
            Some(platform),
            Some(capability),
        );
    }
    match account_status::read_accounts(platform) {
        Ok(accounts) => Payload::Ok {
            platform,
            capabilities,
            accounts,
        },
        Err(error) => Payload::error(error.into(), Some(platform), None),
    }
}

pub fn write(
    platform: &str,
    version: u32,
    require: Option<Capability>,
) -> anyhow::Result<ExitCode> {
    let payload = account_status(platform, version, require);
    let exit_code = match &payload {
        Payload::Ok { .. } => ExitCode::SUCCESS,
        Payload::Error { error, .. } => ExitCode::from(error.code.exit_code()),
    };
    let mut stdout = io::stdout().lock();
    serde_json::to_writer(
        &mut stdout,
        &Response {
            schema: SCHEMA,
            api_version: API_VERSION,
            payload,
        },
    )?;
    stdout.write_all(b"\n")?;
    Ok(exit_code)
}
