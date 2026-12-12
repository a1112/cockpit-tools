use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::Serialize;
use tauri_plugin_autostart::ManagerExt as _;

use crate::models::InstanceStore;
use crate::modules;
use crate::modules::config::{self, UserConfig};
use crate::modules::data_transfer_checkpoint::{self, ImportCheckpoint};
use crate::modules::websocket;

#[tauri::command]
pub fn data_transfer_import_digest(content: String) -> String {
    data_transfer_checkpoint::digest(&content)
}

#[tauri::command]
pub fn data_transfer_get_import_checkpoint() -> Result<Option<ImportCheckpoint>, String> {
    let path = config::get_data_dir()?.join("data_transfer_import_checkpoint.json");
    data_transfer_checkpoint::read(&path)
}

#[tauri::command]
pub fn data_transfer_set_import_checkpoint(
    expected: Option<ImportCheckpoint>,
    checkpoint: Option<ImportCheckpoint>,
) -> Result<(), String> {
    let path = config::get_data_dir()?.join("data_transfer_import_checkpoint.json");
    data_transfer_checkpoint::compare_and_set(&path, expected, checkpoint)
}

fn get_app_auto_launch_enabled(app: &tauri::AppHandle) -> Result<bool, String> {
    app.autolaunch()
        .is_enabled()
        .map_err(|err| format!("读取应用自启动状态失败: {}", err))
}

fn apply_app_auto_launch_enabled(app: &tauri::AppHandle, enabled: bool) -> Result<(), String> {
    if enabled {
        app.autolaunch()
            .enable()
            .map_err(|err| format!("启用应用自启动失败: {}", err))
    } else {
        app.autolaunch()
            .disable()
            .map_err(|err| format!("停用应用自启动失败: {}", err))
    }
}

fn load_instance_store_by_platform(platform: &str) -> Result<InstanceStore, String> {
    match platform {
        "antigravity" => modules::instance::load_instance_store(),
        "codex" => modules::codex_instance::load_instance_store(),
        "github-copilot" => modules::github_copilot_instance::load_instance_store(),
        "windsurf" => modules::windsurf_instance::load_instance_store(),
        "kiro" => modules::kiro_instance::load_instance_store(),
        "cursor" => modules::cursor_instance::load_instance_store(),
        "gemini" => modules::gemini_instance::load_instance_store(),
        "codebuddy" => modules::codebuddy_instance::load_instance_store(),
        "codebuddy_cn" => modules::codebuddy_cn_instance::load_instance_store(),
        "qoder" => modules::qoder_instance::load_instance_store(),
        "trae" => modules::trae_instance::load_instance_store(),
        "workbuddy" => modules::workbuddy_instance::load_instance_store(),
        _ => Err("不支持的实例平台".to_string()),
    }
}

fn save_instance_store_by_platform(platform: &str, store: &InstanceStore) -> Result<(), String> {
    match platform {
        "antigravity" => modules::instance::save_instance_store(store),
        "codex" => modules::codex_instance::save_instance_store(store),
        "github-copilot" => modules::github_copilot_instance::save_instance_store(store),
        "windsurf" => modules::windsurf_instance::save_instance_store(store),
        "kiro" => modules::kiro_instance::save_instance_store(store),
        "cursor" => modules::cursor_instance::save_instance_store(store),
        "gemini" => modules::gemini_instance::save_instance_store(store),
        "codebuddy" => modules::codebuddy_instance::save_instance_store(store),
        "codebuddy_cn" => modules::codebuddy_cn_instance::save_instance_store(store),
        "qoder" => modules::qoder_instance::save_instance_store(store),
        "trae" => modules::trae_instance::save_instance_store(store),
        "workbuddy" => modules::workbuddy_instance::save_instance_store(store),
        _ => Err("不支持的实例平台".to_string()),
    }
}

fn sanitize_instance_store(store: &InstanceStore) -> InstanceStore {
    let mut next = store.clone();
    next.default_settings.last_pid = None;
    for instance in &mut next.instances {
        instance.last_pid = None;
        instance.last_launched_at = None;
    }
    next
}

#[tauri::command]
pub fn data_transfer_get_user_config() -> Result<UserConfig, String> {
    Ok(config::get_user_config())
}

fn read_optional_json(path: &Path) -> Result<Option<serde_json::Value>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|err| err.to_string()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
pub fn data_transfer_get_auto_launch(app: tauri::AppHandle) -> Result<bool, String> {
    get_app_auto_launch_enabled(&app)
}

#[tauri::command]
pub fn data_transfer_read_config_store(stage: String) -> Result<Option<serde_json::Value>, String> {
    let path = match stage.as_str() {
        "modelGroups" => modules::group_settings::get_group_settings_path(),
        "antigravityScheduler" => modules::wakeup_scheduler::tasks_state_path()?,
        "codexRuntime" => modules::codex_wakeup::runtime_config_path()?,
        "codexTasks" => modules::codex_wakeup::tasks_path()?,
        _ => return Err("transfer_checkpoint_incompatible".into()),
    };
    read_optional_json(&path)
}

#[tauri::command]
pub fn data_transfer_user_config_matches(config: UserConfig) -> Result<bool, String> {
    let Some(stored) = read_optional_json(&config::get_user_config_path()?)? else {
        return Ok(false);
    };
    let stored_config: UserConfig =
        serde_json::from_value(stored).map_err(|err| err.to_string())?;
    same_serialized_config(&config, &stored_config)
}

fn same_serialized_config<T: Serialize>(expected: &T, actual: &T) -> Result<bool, String> {
    let expected = serde_json::to_value(expected).map_err(|err| err.to_string())?;
    let actual = serde_json::to_value(actual).map_err(|err| err.to_string())?;
    Ok(expected == actual)
}

#[tauri::command]
pub fn data_transfer_get_zed_selection() -> Result<Option<String>, String> {
    modules::zed_account::read_persisted_selection()
}

#[tauri::command]
pub fn data_transfer_apply_user_config(
    app: tauri::AppHandle,
    config: UserConfig,
) -> Result<bool, String> {
    let current = config::get_user_config();
    let needs_restart = current.ws_port != config.ws_port
        || current.ws_enabled != config.ws_enabled
        || current.report_enabled != config.report_enabled
        || current.report_port != config.report_port
        || current.report_token != config.report_token;
    let language_changed = current.language != config.language;

    #[cfg(target_os = "macos")]
    let hide_dock_icon_changed = current.hide_dock_icon != config.hide_dock_icon;

    config::save_user_config(&config)?;

    if let Err(err) = modules::floating_card_window::apply_floating_card_always_on_top(&app) {
        modules::logger::log_warn(&format!("[DataTransfer] 应用悬浮卡片置顶状态失败: {}", err));
    }

    #[cfg(target_os = "macos")]
    if hide_dock_icon_changed {
        crate::apply_macos_activation_policy(&app);
    }

    if language_changed {
        let normalized_language = config.language.clone();
        websocket::broadcast_language_changed(&normalized_language, "desktop");
        modules::sync_settings::write_sync_setting("language", &normalized_language);
        if let Err(err) = modules::tray::update_tray_menu(&app) {
            modules::logger::log_warn(&format!("[DataTransfer] 语言变更后刷新托盘失败: {}", err));
        }
    }

    Ok(needs_restart)
}

#[tauri::command]
pub fn data_transfer_apply_auto_launch(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    if get_app_auto_launch_enabled(&app)? != enabled {
        apply_app_auto_launch_enabled(&app, enabled)?;
    }
    Ok(())
}

#[tauri::command]
pub fn data_transfer_restore_zed_selection(account_id: String) -> Result<(), String> {
    let current = modules::zed_account::read_persisted_selection()
        .unwrap_or_else(|_| modules::zed_account::resolve_current_account_id());
    if current.as_deref() != Some(account_id.as_str()) {
        modules::zed_account::set_current_account_id(Some(&account_id))?;
    }
    Ok(())
}

#[tauri::command]
pub fn data_transfer_get_instance_store(platform: String) -> Result<InstanceStore, String> {
    load_instance_store_by_platform(platform.trim())
}

#[tauri::command]
pub fn data_transfer_instance_store_matches(
    platform: String,
    store: InstanceStore,
) -> Result<bool, String> {
    let stored = load_instance_store_by_platform(platform.trim())?;
    same_serialized_config(
        &sanitize_instance_store(&store),
        &sanitize_instance_store(&stored),
    )
}

#[tauri::command]
pub fn data_transfer_replace_instance_store(
    platform: String,
    store: InstanceStore,
) -> Result<(), String> {
    let sanitized = sanitize_instance_store(&store);
    save_instance_store_by_platform(platform.trim(), &sanitized)
}
