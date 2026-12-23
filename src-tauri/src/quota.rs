use crate::radar::parse_model_and_effort;
use crate::types::{AgentKind, AgentQuotaReport, QuotaBucket, QuotaSnapshot, Sub2ApiQuotaConfig};
use chrono::{DateTime, NaiveDate, NaiveDateTime, SecondsFormat, Utc};
use regex::Regex;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime};
use tokio::sync::Mutex;
use url::{Position, Url};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
const CACHE_TTL_MS: i64 = 60_000;
const TAIL_BYTES: u64 = 64 * 1024;

fn clean(s: &str) -> Option<&str> {
    Some(s.trim()).filter(|s| !s.is_empty())
}

fn text(value: &Value) -> Option<&str> {
    value.as_str().and_then(clean)
}

fn coalesce<'a>(first: &'a Value, other: &'a Value) -> &'a Value {
    if first.is_null() {
        other
    } else {
        first
    }
}

fn percent(n: f64) -> u32 {
    n.clamp(0.0, 100.0).round() as u32
}

fn reset_iso(value: &Value) -> Option<String> {
    static NUMERIC: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[0-9]+(?:\.[0-9]+)?$").unwrap());
    let number = if let Some(s) = text(value) {
        if NUMERIC.is_match(s) {
            s.parse::<f64>().ok()?
        } else if s.len() == 10 {
            let day = NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
            return Some(
                day.and_hms_opt(0, 0, 0)?
                    .and_utc()
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
            );
        } else {
            if !matches!(s.as_bytes().get(10), Some(b'T' | b't')) {
                return None;
            }
            if let Ok(date) = DateTime::parse_from_rfc3339(s) {
                return Some(if s.contains('T') {
                    s.into()
                } else {
                    date.with_timezone(&Utc)
                        .to_rfc3339_opts(SecondsFormat::Millis, true)
                });
            }
            NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S%.f")
                .or_else(|_| NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M"))
                .ok()?;
            return Some(s.into());
        }
    } else {
        value.as_f64()?
    };
    let millis = if number < 1e12 {
        number * 1_000.0
    } else {
        number
    };
    Some(
        DateTime::<Utc>::from_timestamp_millis(millis as i64)?
            .to_rfc3339_opts(SecondsFormat::Millis, true),
    )
}

fn empty_report(agent: AgentKind, source: &str, now: i64) -> AgentQuotaReport {
    AgentQuotaReport {
        agent,
        source: source.into(),
        available: false,
        updated_at: now,
        provider_label: None,
        active_model: None,
        active_model_label: None,
        active_reasoning_effort: None,
        buckets: Vec::new(),
        note: None,
        error: None,
    }
}

fn agy_bucket(group: &str, data: &Value) -> Option<QuotaBucket> {
    static FIVE_HOURS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)(?:^|[^0-9])5[ -]?h").unwrap());
    let fraction = data["remaining_fraction"].as_f64()?;
    let group = if group.eq_ignore_ascii_case("Gemini Models") {
        "Gemini"
    } else if group.eq_ignore_ascii_case("Claude and GPT models") {
        "Claude / GPT"
    } else {
        group
    };
    let name = text(&data["name"]);
    let raw = text(&data["window"]).or(name).unwrap_or_default();
    let (window, label) = if FIVE_HOURS.is_match(raw) {
        ("5h", "5小时剩余")
    } else if raw.to_ascii_lowercase().contains("week") {
        ("weekly", "周额度剩余")
    } else {
        ("other", name.or_else(|| clean(raw)).unwrap_or("剩余额度"))
    };
    Some(QuotaBucket {
        id: text(&data["id"])
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{group}:{raw}")),
        group: group.into(),
        label: label.into(),
        window: window.into(),
        remaining_percent: percent(fraction * 100.0),
        reset_at: reset_iso(&data["reset_time"]),
        detail: text(&data["description"]).map(str::to_owned),
    })
}

pub fn parse_agy_usage_output(raw: &str, now: i64) -> AgentQuotaReport {
    static PERCENT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^-?[0-9]+(?:\.[0-9]+)?%$").unwrap());
    let raw = raw.trim();
    let mut buckets = Vec::new();
    if raw.starts_with('{') {
        if let Ok(root) = serde_json::from_str::<Value>(raw) {
            if let Some(groups) = root["command"]["data"]["groups"].as_array() {
                for group in groups {
                    if let (Some(name), Some(entries)) =
                        (text(&group["name"]), group["buckets"].as_array())
                    {
                        buckets.extend(entries.iter().filter_map(|entry| agy_bucket(name, entry)));
                    }
                }
            }
        }
    } else {
        for line in raw.lines() {
            let mut fields = line.split('\t').map(str::trim);
            let (Some(group), Some(name), Some(remaining)) =
                (fields.next(), fields.next(), fields.next())
            else {
                continue;
            };
            if group.is_empty() || name.is_empty() || !PERCENT.is_match(remaining) {
                continue;
            }
            let Ok(n) = remaining[..remaining.len() - 1].parse::<f64>() else {
                continue;
            };
            let data =
                json!({"name": name, "remaining_fraction": n / 100.0, "reset_time": fields.next()});
            buckets.extend(agy_bucket(group, &data));
        }
    }
    let available = !buckets.is_empty();
    AgentQuotaReport {
        available,
        buckets,
        provider_label: Some("Antigravity".into()),
        error: (!available).then(|| "未获取到 AGY 额度数据".into()),
        ..empty_report(
            AgentKind::Agy,
            if available { "agy_cli" } else { "unavailable" },
            now,
        )
    }
}

// Decode only display fields. Never pass provider tables, headers or credentials to the UI.
pub fn parse_codex_config_summary(
    toml_str: &str,
) -> (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
) {
    static SECTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r#"^\[\s*model_providers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([a-zA-Z0-9_-]+))\s*\]\s*(?:#.*)?$"#
    ).unwrap()
    });
    static LITERAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"^(?:("(?:[^"\\]|\\.)*")|'([^']*)')\s*(?:#.*)?$"#).unwrap());
    let (mut provider, mut name, mut model, mut effort) = (None, None, None, None);
    let (mut root, mut selected) = (true, false);
    let mut multiline: Option<&str> = None;
    for line in toml_str.lines().map(str::trim) {
        if let Some(end) = multiline {
            if line.contains(end) {
                multiline = None;
            }
            continue;
        }
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            root = false;
            selected = SECTION.captures(line).is_some_and(|m| {
                m.get(1).or(m.get(2)).or(m.get(3)).map(|v| v.as_str()) == provider.as_deref()
            });
            continue;
        }
        let Some((key, raw)) = line.split_once('=') else {
            continue;
        };
        let raw = raw.trim_start();
        if raw.starts_with("\"\"\"") || raw.starts_with("'''") {
            let delimiter = &raw[..3];
            if !raw[3..].contains(delimiter) {
                multiline = Some(delimiter);
            }
            continue;
        }
        let field = match key.trim_end() {
            "model_provider" if root => &mut provider,
            "model" if root => &mut model,
            "model_reasoning_effort" if root => &mut effort,
            "name" if selected => &mut name,
            _ => continue,
        };
        let Some(literal) = LITERAL.captures(raw) else {
            continue;
        };
        let value = if let Some(s) = literal.get(2) {
            s.as_str().to_owned()
        } else if let Ok(s) = serde_json::from_str::<String>(&literal[1]) {
            s
        } else {
            continue;
        };
        *field = clean(&value).map(str::to_owned);
    }
    (provider, name, model, effort)
}

fn official_weekly(limits: &Value) -> Option<QuotaBucket> {
    let limits = limits.as_object()?;
    let keys = std::iter::once("secondary").chain(
        limits
            .keys()
            .map(String::as_str)
            .filter(|k| *k != "secondary"),
    );
    for key in keys {
        let Some(limit) = limits.get(key) else {
            continue;
        };
        let Some(used) = limit["used_percent"].as_f64() else {
            continue;
        };
        if key == "secondary"
            || limit["window"] == "weekly"
            || limit["window_minutes"]
                .as_f64()
                .is_some_and(|n| n >= 1440.0)
        {
            return Some(QuotaBucket {
                id: format!("codex-{key}"),
                group: "Codex".into(),
                window: "weekly".into(),
                label: "周额度剩余".into(),
                remaining_percent: percent(100.0 - used),
                reset_at: reset_iso(&limit["resets_at"]),
                detail: None,
            });
        }
    }
    None
}

pub fn parse_codex_quota_metadata(
    config_toml: &str,
    rate_limits: Option<&Value>,
    turn_ctx: Option<(&str, Option<&str>)>,
    now: i64,
) -> AgentQuotaReport {
    let (provider, name, model, effort) = parse_codex_config_summary(config_toml);
    let (active_model, active_model_label, active_reasoning_effort) = parse_model_and_effort(
        &AgentKind::Codex,
        turn_ctx.and_then(|(m, _)| clean(m)).or(model.as_deref()),
        turn_ctx
            .and_then(|(_, e)| e.and_then(clean))
            .or(effort.as_deref()),
    );
    let bucket = rate_limits.and_then(official_weekly);
    let available = bucket.is_some();
    let provider_label = if available {
        "OpenAI Codex 官方".into()
    } else {
        name.or(provider).unwrap_or_else(|| "Codex".into())
    };
    AgentQuotaReport {
        available, provider_label: Some(provider_label), active_model, active_model_label, active_reasoning_effort,
        buckets: bucket.into_iter().collect(),
        note: (!available).then(|| "未获取到官方周额度。如使用 Sub2API（如 sub2api.huikaoedu.com），请在设置中配置 Sub2API API Key，通过 /v1/usage 查询周额度。".into()),
        ..empty_report(AgentKind::Codex, if available { "codex_rate_limits" } else { "unavailable" }, now)
    }
}

fn sub_bucket(group: &str, period: &str, data: &Value) -> Option<QuotaBucket> {
    let raw_limit = coalesce(&data["limit"], &data["total_quota"]);
    let limit = raw_limit.as_f64();
    let used = coalesce(&data["used"], &data["used_quota"]).as_f64();
    let remaining = data["remaining"].as_f64().or_else(|| Some(limit? - used?));
    let (remaining_percent, detail) = match (limit, remaining) {
        (Some(l), Some(r)) if l > 0.0 && r.is_finite() => (
            percent(r / l * 100.0),
            Some(format!("剩余 ${r:.2} / ${l:.2}")),
        ),
        _ if period == "weekly" && (raw_limit.is_null() || limit.is_some_and(|l| l > 0.0)) => {
            (percent(100.0 - data["used_percent"].as_f64()?), None)
        }
        _ => return None,
    };
    let (window, label) = match period {
        "weekly" => ("weekly", "周额度剩余"),
        "daily" => ("daily", "日额度剩余"),
        "monthly" => ("other", "月额度剩余"),
        _ => ("other", "剩余额度"),
    };
    Some(QuotaBucket {
        id: format!("sub2api-{period}"),
        group: group.into(),
        label: label.into(),
        window: window.into(),
        remaining_percent,
        detail,
        reset_at: reset_iso(coalesce(&data["reset_at"], &data["resets_at"])),
    })
}

fn sub_quota(data: &Value, group: &str) -> Option<QuotaBucket> {
    let period_bucket = |period: &str| {
        for source in [&data["subscription"], data] {
            if !source.is_object() {
                continue;
            }
            if let Some(bucket) = sub_bucket(group, period, &source[period]) {
                return Some(bucket);
            }
            let flat = json!({
                "limit": coalesce(&source[format!("{period}_limit")], &source[format!("{period}_limit_usd")]),
                "used": coalesce(&source[format!("{period}_used")], &source[format!("{period}_usage_usd")]),
                "remaining": source[format!("{period}_remaining")],
                "reset_at": source[format!("{period}_reset_at")],
            });
            if let Some(bucket) = sub_bucket(group, period, &flat) {
                return Some(bucket);
            }
        }
        None
    };
    if let Some(bucket) = period_bucket("weekly") {
        return Some(bucket);
    }
    let quota = &data["quota"];
    for limits in [quota, &quota["rate_limits"], &data["rate_limits"]] {
        if let Some(entries) = limits.as_array() {
            for entry in entries {
                if matches!(entry["window"].as_str(), Some("weekly" | "7d")) {
                    if let Some(bucket) = sub_bucket(group, "weekly", entry) {
                        return Some(bucket);
                    }
                }
            }
        } else {
            for key in ["weekly", "7d"] {
                if let Some(bucket) = sub_bucket(group, "weekly", &limits[key]) {
                    return Some(bucket);
                }
            }
        }
    }
    period_bucket("daily")
        .or_else(|| period_bucket("monthly"))
        .or_else(|| sub_bucket(group, "total", quota))
        .or_else(|| {
            sub_bucket(
                group,
                "total",
                &json!({
                    "limit": coalesce(&data["limit"], &data["total_quota"]),
                    "used": coalesce(&data["used"], &data["used_quota"]),
                    "remaining": coalesce(&data["remaining"], &data["balance"]),
                    "reset_at": coalesce(&data["reset_at"], &data["resets_at"]),
                }),
            )
        })
}

pub fn parse_sub2api_usage_json(
    val: &Value,
    provider_label: Option<&str>,
    active_model: Option<&str>,
    active_effort: Option<&str>,
    now: i64,
) -> AgentQuotaReport {
    let group = [&val["subscription"], val]
        .into_iter()
        .find_map(|source| {
            ["plan_name", "group_name", "plan", "group"]
                .into_iter()
                .find_map(|key| text(&source[key]))
        })
        .or_else(|| provider_label.and_then(clean))
        .unwrap_or("Sub2API");
    let (active_model, active_model_label, active_reasoning_effort) =
        parse_model_and_effort(&AgentKind::Codex, active_model, active_effort);
    let bucket = sub_quota(val, group);
    let note = bucket.is_none().then(|| match val["balance"].as_f64() {
        Some(n) => format!("当前 Sub2API 账号为余额计费模式（余额 ${n:.2}），未配置周额度上限。"),
        None => "未获取到可用的 Sub2API 额度，请确认账号已配置周额度上限。".into(),
    });
    AgentQuotaReport {
        provider_label: Some(group.into()),
        active_model,
        active_model_label,
        active_reasoning_effort,
        available: bucket.is_some(),
        buckets: bucket.into_iter().collect(),
        note,
        ..empty_report(AgentKind::Codex, "sub2api", now)
    }
}

fn codex_home() -> Option<PathBuf> {
    std::env::var_os("CODEX_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".codex")))
}

fn suggested_url(name: Option<&str>) -> String {
    static DOMAIN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^[a-z0-9.-]+\.[a-z]{2,}$").unwrap());
    match name.filter(|s| DOMAIN.is_match(s)) {
        Some(domain) => format!("https://{domain}"),
        None => std::env::var("SUB2API_BASE_URL").unwrap_or_default(),
    }
}

fn usage_url(raw: &str) -> Option<Url> {
    let raw = clean(raw)?;
    let mut url = if raw.contains("://") {
        Url::parse(raw).ok()?
    } else {
        Url::parse(&format!("https://{raw}")).ok()?
    };
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return None;
    }
    url.set_username("").ok()?;
    url.set_password(None).ok()?;
    url.set_query(None);
    url.set_fragment(None);
    let path = url.path().trim_end_matches('/');
    let suffix = if path.ends_with("/v1/usage") {
        ""
    } else if path.ends_with("/v1") {
        "/usage"
    } else {
        "/v1/usage"
    };
    url.set_path(&format!("{path}{suffix}"));
    Some(url)
}

fn latest_session(dir: &Path, depth: usize, best: &mut Option<(SystemTime, PathBuf)>) {
    if depth > 5 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            latest_session(&path, depth + 1, best);
        } else if kind.is_file() && path.extension().is_some_and(|s| s == "jsonl") {
            if let Ok(modified) = entry.metadata().and_then(|m| m.modified()) {
                let candidate = (modified, path);
                if best.as_ref().is_none_or(|prev| candidate > *prev) {
                    *best = Some(candidate);
                }
            }
        }
    }
}

#[derive(Default)]
struct SessionMetadata {
    limits: Option<Value>,
    turn: Option<(String, Option<String>)>,
}

fn session_metadata(dir: &Path) -> Option<SessionMetadata> {
    let mut latest = None;
    latest_session(dir, 0, &mut latest);
    let mut file = fs::File::open(latest?.1).ok()?;
    let size = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(size.saturating_sub(TAIL_BYTES)))
        .ok()?;
    let mut tail = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut tail).ok()?;
    let mut meta = SessionMetadata::default();
    for line in String::from_utf8_lossy(&tail).lines().rev() {
        if !line.contains("\"token_count\"") && !line.contains("\"turn_context\"") {
            continue;
        }
        let Ok(row) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let payload = &row["payload"];
        if meta.limits.is_none()
            && row["type"] == "event_msg"
            && payload["type"] == "token_count"
            && payload["rate_limits"].is_object()
        {
            meta.limits = Some(payload["rate_limits"].clone());
        }
        if meta.turn.is_none() && row["type"] == "turn_context" {
            let model = text(&payload["model"]);
            let effort = text(&payload["effort"])
                .or_else(|| text(&payload["reasoning_effort"]))
                .or_else(|| text(&payload["collaboration_mode"]["settings"]["reasoning_effort"]));
            if model.is_some() || effort.is_some() {
                meta.turn = Some((model.unwrap_or_default().into(), effort.map(str::to_owned)));
            }
        }
        if meta.limits.is_some() && meta.turn.is_some() {
            break;
        }
    }
    Some(meta)
}

async fn agy_quota(exe: Option<String>) -> AgentQuotaReport {
    let now = Utc::now().timestamp_millis();
    let failure = |err: &str| AgentQuotaReport {
        error: Some(err.trim().chars().take(160).collect()),
        ..empty_report(AgentKind::Agy, "unavailable", now)
    };
    let Some(exe) = exe.filter(|s| !s.is_empty()) else {
        return failure("未检测到 agy.exe，无法获取 AGY 账号剩余额度");
    };
    let mut command = Command::new(exe);
    command.args(["usage", "--json"]).stdin(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let mut command = tokio::process::Command::from(command);
    let Ok(Ok(output)) =
        tokio::time::timeout(Duration::from_secs(9), command.kill_on_drop(true).output()).await
    else {
        return failure("agy usage 查询失败");
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    if !output.status.success() && stdout.trim().is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return failure(clean(&stderr).unwrap_or("agy usage 查询失败"));
    }
    parse_agy_usage_output(&stdout, now)
}

pub struct QuotaService {
    cached: Mutex<Option<QuotaSnapshot>>,
    refresh: Mutex<()>,
    client: reqwest::Client,
}

impl Default for QuotaService {
    fn default() -> Self {
        Self {
            cached: Mutex::new(None),
            refresh: Mutex::new(()),
            client: reqwest::Client::new(),
        }
    }
}

impl QuotaService {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get_suggested_sub2api_url(&self) -> String {
        let config = codex_home()
            .and_then(|p| fs::read_to_string(p.join("config.toml")).ok())
            .unwrap_or_default();
        suggested_url(parse_codex_config_summary(&config).1.as_deref())
    }

    pub async fn get_cached(&self) -> Option<QuotaSnapshot> {
        self.cached.lock().await.clone()
    }

    pub async fn query_sub2api_usage(
        &self,
        raw_base_url: &str,
        api_key: &str,
        provider_label: Option<&str>,
        active_model: Option<&str>,
        active_effort: Option<&str>,
    ) -> (bool, AgentQuotaReport) {
        let now = Utc::now().timestamp_millis();
        let provider_label = provider_label.and_then(clean);
        let failure = |fallback: &str, error: String| {
            (
                false,
                AgentQuotaReport {
                    provider_label: Some(provider_label.unwrap_or(fallback).into()),
                    error: Some(error),
                    ..empty_report(AgentKind::Codex, "sub2api", now)
                },
            )
        };
        let Some(url) = usage_url(raw_base_url) else {
            return failure(
                "Sub2API",
                "Sub2API 地址格式不合法，请输入如 https://sub2api.huikaoedu.com".into(),
            );
        };
        let host = url[Position::BeforeHost..Position::AfterPort].to_owned();
        let request_error = |e: reqwest::Error| {
            let error = if e.is_timeout() {
                "请求 Sub2API /v1/usage 超时 (8s)"
            } else {
                "无法连接到 Sub2API 网关"
            };
            failure("Sub2API", error.into())
        };
        let response = match self
            .client
            .get(url)
            .timeout(Duration::from_secs(8))
            .bearer_auth(api_key.trim())
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
        {
            Ok(response) => response,
            Err(e) => return request_error(e),
        };
        if !response.status().is_success() {
            let status = response.status().as_u16();
            let error = if matches!(status, 401 | 403) {
                format!("Sub2API 鉴权失败 (HTTP {status})，请检查 API Key (sk-...)")
            } else {
                format!("Sub2API 额度接口返回 HTTP {status}")
            };
            return failure(&host, error);
        }
        match response.json::<Value>().await {
            Ok(data) => (
                true,
                parse_sub2api_usage_json(
                    &data,
                    provider_label.or(Some(&host)),
                    active_model,
                    active_effort,
                    now,
                ),
            ),
            Err(e) => request_error(e),
        }
    }

    async fn codex_quota(
        &self,
        cfg: Option<Sub2ApiQuotaConfig>,
        key: Option<String>,
    ) -> AgentQuotaReport {
        let now = Utc::now().timestamp_millis();
        let (official, suggested) = tokio::task::spawn_blocking(move || {
            let home = codex_home();
            let config = home
                .as_ref()
                .and_then(|p| fs::read_to_string(p.join("config.toml")).ok())
                .unwrap_or_default();
            let meta = home
                .and_then(|p| session_metadata(&p.join("sessions")))
                .unwrap_or_default();
            let ctx = meta.turn.as_ref().map(|(m, e)| (m.as_str(), e.as_deref()));
            (
                parse_codex_quota_metadata(&config, meta.limits.as_ref(), ctx, now),
                suggested_url(parse_codex_config_summary(&config).1.as_deref()),
            )
        })
        .await
        .unwrap_or_else(|_| {
            (
                parse_codex_quota_metadata("", None, None, now),
                suggested_url(None),
            )
        });
        if cfg.as_ref().is_some_and(|c| !c.enabled) {
            return official;
        }
        let key = key
            .filter(|s| !s.is_empty())
            .or_else(|| std::env::var("SUB2API_API_KEY").ok());
        let Some(key) = key.as_deref().and_then(clean) else {
            return official;
        };
        let base = cfg
            .map(|c| c.base_url)
            .filter(|s| !s.is_empty())
            .unwrap_or(suggested);
        let Some(url) = usage_url(&base) else {
            return official;
        };
        let host = &url[Position::BeforeHost..Position::AfterPort];
        self.query_sub2api_usage(
            url.as_str(),
            key,
            Some(host),
            official.active_model.as_deref(),
            official.active_reasoning_effort.as_deref(),
        )
        .await
        .1
    }

    pub async fn get_snapshot(
        &self,
        force: bool,
        agy_exe: Option<String>,
        sub2api_cfg: Option<Sub2ApiQuotaConfig>,
        sub2api_key: Option<String>,
    ) -> QuotaSnapshot {
        if !force {
            if let Some(snapshot) = self.get_cached().await {
                if Utc::now().timestamp_millis() - snapshot.updated_at < CACHE_TTL_MS {
                    return snapshot;
                }
            }
        }
        // Joining an in-flight refresh also satisfies a forced refresh.
        let _guard = match self.refresh.try_lock() {
            Ok(guard) => guard,
            Err(_) => {
                let guard = self.refresh.lock().await;
                if let Some(snapshot) = self.get_cached().await {
                    return snapshot;
                }
                guard
            }
        };
        let (agy, codex) = tokio::join!(
            agy_quota(agy_exe),
            self.codex_quota(sub2api_cfg, sub2api_key)
        );
        let snapshot = QuotaSnapshot {
            agy,
            codex,
            updated_at: Utc::now().timestamp_millis(),
        };
        *self.cached.lock().await = Some(snapshot.clone());
        snapshot
    }
}
