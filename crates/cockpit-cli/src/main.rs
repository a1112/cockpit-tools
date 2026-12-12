use anyhow::{bail, Error};
use clap::{Parser, Subcommand};
use cockpit_core::modules::{cursor_account, gemini_account, github_copilot_account};
use colored::*;
use std::process::ExitCode;
use tabled::{Table, Tabled};

mod status;

#[derive(Parser)]
#[command(author, version, about = "Cockpit Tools CLI", long_about = None)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// List accounts for a platform
    List {
        /// The platform (cursor, gemini, copilot)
        platform: String,
    },
    /// Switch accounts for a specific platform
    Switch {
        /// The platform (cursor, gemini, copilot)
        platform: String,
        /// The account ID or email to switch to
        account: String,
    },
    /// Show current quota for a platform
    Quota {
        /// The platform (cursor, gemini, copilot)
        platform: String,
    },
    /// Read redacted account metadata and CLI capabilities as versioned JSON
    Status {
        /// The platform (cursor, gemini, copilot)
        platform: String,
        /// Version of the status response contract
        #[arg(long, default_value_t = status::API_VERSION)]
        api_version: u32,
        /// Require a CLI capability before reading account metadata
        #[arg(long, value_enum)]
        require: Option<status::Capability>,
    },
}

#[derive(Tabled)]
struct AccountDisplay {
    #[tabled(rename = "ID")]
    id: String,
    #[tabled(rename = "Email")]
    email: String,
    #[tabled(rename = "Plan")]
    plan: String,
    #[tabled(rename = "Tags")]
    tags: String,
}

#[tokio::main]
async fn main() -> anyhow::Result<ExitCode> {
    let cli = Cli::parse();

    match cli.command {
        Some(Commands::List { platform }) => match platform.to_lowercase().as_str() {
            "cursor" => {
                let accounts = cursor_account::list_accounts_checked().map_err(Error::msg)?;
                display_accounts(
                    accounts
                        .iter()
                        .map(|a| AccountDisplay {
                            id: a.id.clone(),
                            email: a.email.clone(),
                            plan: a.membership_type.clone().unwrap_or_default(),
                            tags: a.tags.as_ref().map(|t| t.join(", ")).unwrap_or_default(),
                        })
                        .collect(),
                );
            }
            "gemini" => {
                let accounts = gemini_account::list_accounts_checked().map_err(Error::msg)?;
                display_accounts(
                    accounts
                        .iter()
                        .map(|a| AccountDisplay {
                            id: a.id.clone(),
                            email: a.email.clone(),
                            plan: a.plan_name.clone().unwrap_or_default(),
                            tags: a.tags.as_ref().map(|t| t.join(", ")).unwrap_or_default(),
                        })
                        .collect(),
                );
            }
            "copilot" | "github_copilot" => {
                let accounts =
                    github_copilot_account::list_accounts_checked().map_err(Error::msg)?;
                display_accounts(
                    accounts
                        .iter()
                        .map(|a| AccountDisplay {
                            id: a.id.clone(),
                            email: a.github_email.clone().unwrap_or_default(),
                            plan: a.copilot_plan.clone().unwrap_or_default(),
                            tags: a.tags.as_ref().map(|t| t.join(", ")).unwrap_or_default(),
                        })
                        .collect(),
                );
            }
            _ => bail!("Unknown platform: {platform}"),
        },
        Some(Commands::Switch { platform, account }) => match platform.to_lowercase().as_str() {
            "cursor" => {
                let id = if account.contains('@') {
                    let accounts = cursor_account::list_accounts_checked().map_err(Error::msg)?;
                    resolve_account_email(
                        &account,
                        accounts.iter().map(|a| (a.id.as_str(), a.email.as_str())),
                    )?
                } else {
                    account.clone()
                };
                cursor_account::inject_to_cursor(&id).map_err(Error::msg)?;
                println!(
                    "{} Successfully switched Cursor account to {}",
                    "Success:".green(),
                    account
                );
            }
            "gemini" => {
                let id = if account.contains('@') {
                    let accounts = gemini_account::list_accounts_checked().map_err(Error::msg)?;
                    resolve_account_email(
                        &account,
                        accounts.iter().map(|a| (a.id.as_str(), a.email.as_str())),
                    )?
                } else {
                    account.clone()
                };
                gemini_account::inject_to_gemini(&id).map_err(Error::msg)?;
                println!(
                    "{} Successfully switched Gemini account to {}",
                    "Success:".green(),
                    account
                );
            }
            "copilot" | "github_copilot" => {
                bail!("Use the desktop app to switch GitHub Copilot accounts.");
            }
            _ => bail!("Unknown platform: {platform}"),
        },
        Some(Commands::Quota { platform }) => {
            bail!("Quota command is unavailable for {platform}.");
        }
        Some(Commands::Status {
            platform,
            api_version,
            require,
        }) => {
            return status::write(&platform, api_version, require);
        }
        None => {
            println!("Welcome to Cockpit CLI! Use --help for commands.");
        }
    }

    Ok(ExitCode::SUCCESS)
}

fn resolve_account_email<'a>(
    input: &str,
    accounts: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> anyhow::Result<String> {
    let mut matches = accounts
        .into_iter()
        .filter(|(_, email)| email.eq_ignore_ascii_case(input));
    let Some((id, _)) = matches.next() else {
        bail!("No account matches {input}.");
    };
    if matches.next().is_some() {
        bail!("Multiple accounts match {input}. Use the account ID.");
    }
    Ok(id.to_owned())
}

fn display_accounts(accounts: Vec<AccountDisplay>) {
    if accounts.is_empty() {
        println!("No accounts found.");
    } else {
        println!("{}", Table::new(accounts).to_string());
    }
}
