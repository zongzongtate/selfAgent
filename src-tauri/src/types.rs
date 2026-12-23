use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    Codex,
    Agy,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ClientSurface {
    Desktop,
    Cli,
    Ide,
    Managed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RadarStatus {
    Running,
    NeedsAttention,
    CompletedUnseen,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RadarConfidence {
    High,
    Low,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RadarSource {
    Managed,
    Hook,
    Watcher,
    Heuristic,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRun {
    pub id: String,
    pub agent: AgentKind,
    pub conversation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    pub source: RadarSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_surface: Option<ClientSurface>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_remaining_percent: Option<u32>,
    pub title: String,
    pub project: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_tool: Option<String>,
    #[serde(default)]
    pub touched_files: Vec<String>,
    pub status: RadarStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fully_idle: Option<bool>,
    pub confidence: RadarConfidence,
    pub started_at: i64,
    pub last_active_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingRadarEvent {
    pub agent: AgentKind,
    pub source: RadarSource,
    pub event_type: String,
    pub conversation_id: String,
    #[serde(default)]
    pub turn_id: Option<String>,
    #[serde(default)]
    pub client_surface: Option<ClientSurface>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub model_label: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub context_remaining_percent: Option<u32>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub termination_reason: Option<String>,
    #[serde(default)]
    pub fully_idle: Option<bool>,
    #[serde(default)]
    pub confidence: Option<RadarConfidence>,
    #[serde(default)]
    pub timestamp: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictAgentEntry {
    pub agent: AgentKind,
    pub run_id: String,
    pub title: String,
    pub touched_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictAlert {
    pub id: String,
    pub project: String,
    pub cwd: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    pub agents: Vec<ConflictAgentEntry>,
    pub overlapping_files: Vec<String>,
    pub git_dirty_files: Vec<String>,
    pub severity: String,
    pub detected_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusModeState {
    pub enabled: bool,
    pub notify_when_all_done: bool,
    pub completed_ttl_ms: i64,
    pub sound_enabled: bool,
    pub suppressed_count: usize,
}

impl Default for FocusModeState {
    fn default() -> Self {
        Self {
            enabled: false,
            notify_when_all_done: false,
            completed_ttl_ms: 300_000,
            sound_enabled: true,
            suppressed_count: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FocusModePatch {
    pub enabled: Option<bool>,
    pub notify_when_all_done: Option<bool>,
    pub completed_ttl_ms: Option<i64>,
    pub sound_enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarCounts {
    pub running: usize,
    pub needs_attention: usize,
    pub completed_unseen: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarSnapshot {
    pub runs: Vec<AgentRun>,
    pub conflicts: Vec<ConflictAlert>,
    pub focus: FocusModeState,
    pub counts: RadarCounts,
}

// ---------------------------------------------------------------------------
// Quota
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaBucket {
    pub id: String,
    pub group: String,
    pub label: String,
    pub window: String, // "5h" | "weekly" | "daily" | "credits" | "other"
    pub remaining_percent: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQuotaReport {
    pub agent: AgentKind,
    pub available: bool,
    pub source: String, // "agy_cli" | "codex_rate_limits" | "sub2api" | "unavailable"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_model_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_reasoning_effort: Option<String>,
    pub buckets: Vec<QuotaBucket>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    pub agy: AgentQuotaReport,
    pub codex: AgentQuotaReport,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sub2ApiQuotaConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub base_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_api_key: Option<bool>,
}

fn default_true() -> bool {
    true
}

// ---------------------------------------------------------------------------
// Tasks, Processes, SSH, Clipboard, Snapshots, DIY Widgets
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub note: String,
    pub status: String,
    pub priority: String,
    pub color: String,
    #[serde(default)]
    pub project: String,
    #[serde(default)]
    pub pinned: bool,
    pub start_date: String,
    pub end_date: String,
    #[serde(default)]
    pub progress: u32,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_process_key: Option<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub key: String,
    pub device_id: String,
    pub device_name: String,
    pub provider: String, // "local" | "ssh" | "lan"
    pub pid: u32,
    pub parent_pid: u32,
    pub create_time: String,
    pub name: String,
    pub command_line: String,
    pub category: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_guess: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub memory_mb: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_sec: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchedProcessRule {
    pub id: String,
    pub label: String,
    pub match_mode: String,
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub process_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyword: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exact_create_time: Option<String>,
    #[serde(default)]
    pub notify_on_exit: bool,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LanHubConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub endpoint_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshCommandPreset {
    pub id: String,
    pub label: String,
    pub command: String,
    pub mode: String, // "terminal" | "background"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dangerous: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostProfile {
    pub id: String,
    pub alias: String,
    pub host_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_jump: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_saved_password: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copy_password_on_connect: Option<bool>,
    pub env: String, // "DEV" | "TEST" | "PROD"
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_ssh_config: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monitor_processes: Option<bool>,
    #[serde(default)]
    pub presets: Vec<SshCommandPreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshExecResult {
    pub host_id: String,
    pub command: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardSnippet {
    pub id: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub is_template: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send_to_agy_default: Option<bool>,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotLaunchCmd {
    pub label: String,
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshot {
    pub id: String,
    pub name: String,
    pub project_dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    #[serde(default)]
    pub active_project_filter: String,
    #[serde(default)]
    pub pinned_ssh_ids: Vec<String>,
    #[serde(default)]
    pub pinned_snippet_ids: Vec<String>,
    #[serde(default)]
    pub launch_commands: Vec<SnapshotLaunchCmd>,
    #[serde(default)]
    pub layout_preset_name: String,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyStreamEvent {
    pub session_key: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw: Option<serde_json::Value>,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyCliStatus {
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub codex_installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codex_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStatusReport {
    pub pipe_name: String,
    pub pipe_listening: bool,
    pub forwarder_path: String,
    pub codex_hooks_path: String,
    pub codex_installed: bool,
    pub codex_notify_preserved: bool,
    pub agy_hooks_path: String,
    pub agy_installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_event_at: Option<i64>,
    pub events_received: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiyWidgetDefaultSize {
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiyWidgetManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_version")]
    pub version: String,
    #[serde(default = "default_api_version")]
    pub api_version: u32,
    #[serde(default = "default_entry")]
    pub entry: String,
    pub default_size: DiyWidgetDefaultSize,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generated_by_agy: Option<bool>,
}

fn default_version() -> String {
    "1.0.0".to_string()
}
fn default_api_version() -> u32 {
    1
}
fn default_entry() -> String {
    "index.html".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedDiyWidget {
    pub manifest: DiyWidgetManifest,
    pub dir_path: String,
    pub html_content: String,
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridLayoutItem {
    pub i: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_w: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_h: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeTokens {
    pub id: String,
    pub name: String,
    pub vars: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HudPosition {
    pub x: i32,
    pub y: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutsConfig {
    pub toggle_main: String,
    pub toggle_command_bar: String,
    pub toggle_hud: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ui_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_scale: Option<String>,
    pub active_project: String,
    pub active_project_dir: String,
    pub theme_id: String,
    pub hud_enabled: bool,
    pub hud_edge: String,
    pub hud_auto_hide: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hud_position: Option<HudPosition>,
    pub shortcuts: ShortcutsConfig,
    pub agy_cli_path: String,
    pub agy_default_mode: String,
    pub codex_cli_path: String,
    pub process_poll_interval_ms: u64,
    pub lan_hub: LanHubConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub2api: Option<Sub2ApiQuotaConfig>,
    pub enabled_widgets: Vec<String>,
    pub layout_locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchBootstrapData {
    pub settings: WorkbenchSettings,
    pub themes: Vec<ThemeTokens>,
    pub layouts: HashMap<String, Vec<GridLayoutItem>>,
    pub active_layout_name: String,
    pub tasks: Vec<TaskItem>,
    pub watched_processes: Vec<WatchedProcessRule>,
    pub ssh_hosts: Vec<SshHostProfile>,
    pub snippets: Vec<ClipboardSnippet>,
    pub snapshots: Vec<ProjectSnapshot>,
    pub diy_widgets: Vec<LoadedDiyWidget>,
    pub radar: RadarSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota: Option<QuotaSnapshot>,
    pub cli_status: AgyCliStatus,
    pub hook_status: HookStatusReport,
    pub userdata_dir: String,
}
