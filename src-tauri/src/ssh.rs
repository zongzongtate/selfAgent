use crate::types::{SshExecResult, SshHostProfile};
use base64::Engine;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io;
use std::net::Ipv6Addr;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::time::timeout;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn nonempty(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.is_empty())
}

fn auth(host: &SshHostProfile) -> &str {
    host.auth_method.as_deref().unwrap_or_else(|| {
        if host.from_ssh_config == Some(true) {
            "ssh_config"
        } else if nonempty(&host.identity_file).is_some() {
            "identity_file"
        } else {
            "default_key"
        }
    })
}

fn normalize_host(address: &str) -> &str {
    address
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(address)
}

fn valid_user(user: &str) -> bool {
    (1..=64).contains(&user.len())
        && !user.starts_with('-')
        && user
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn valid_address(address: &str) -> bool {
    if address.is_empty() || address.len() > 253 {
        return false;
    }
    if address.contains(':') {
        return normalize_host(address).parse::<Ipv6Addr>().is_ok();
    }
    let mut parts = address.split('.');
    if parts.clone().count() == 4
        && parts
            .clone()
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
    {
        return parts.all(|s| s.len() <= 3 && s.parse::<u8>().is_ok());
    }
    address
        .strip_suffix('.')
        .unwrap_or(address)
        .split('.')
        .all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
}

fn valid_jump(hop: &str) -> bool {
    static HOP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:([^@]+)@)?(\[[^\]]+\]|[^:@]+)(?::([0-9]{1,5}))?$").unwrap()
    });
    HOP.captures(hop).is_some_and(|m| {
        m.get(1).is_none_or(|u| valid_user(u.as_str()))
            && valid_address(&m[2])
            && m.get(3)
                .is_none_or(|p| p.as_str().parse::<u16>().is_ok_and(|n| n != 0))
    })
}

pub fn validate_ssh_host(host: &SshHostProfile) -> Result<(), String> {
    static PATH: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\p{L}\p{M}\p{N} ._:/\\~@#+(),=-]+$").unwrap());
    let method = auth(host);
    if !matches!(
        method,
        "ssh_config" | "password" | "identity_file" | "default_key"
    ) {
        return Err("SSH 认证方式不合法".into());
    }
    let config = method == "ssh_config";
    if !valid_address(if config { &host.alias } else { &host.host_name }) {
        return Err("SSH 主机别名或地址包含非法字符或以 \"-\" 开头".into());
    }
    if !config && nonempty(&host.user).is_some_and(|s| !valid_user(s)) {
        return Err("SSH 用户名格式不合法".into());
    }
    if !config && host.port == Some(0) {
        return Err("SSH 端口必须是 1-65535 的整数".into());
    }
    if method == "identity_file" {
        let path = host.identity_file.as_deref().unwrap_or_default();
        if path.trim() != path
            || path.starts_with('-')
            || path.ends_with(['/', '\\'])
            || !PATH.is_match(path)
        {
            return Err("SSH 私钥路径不合法".into());
        }
    }
    if nonempty(&host.proxy_jump).is_some_and(|s| !s.split(',').all(valid_jump)) {
        return Err("SSH 跳板机格式应为 [用户@]主机[:端口]，IPv6 需使用方括号".into());
    }
    Ok(())
}

fn read_only(command: &str) -> bool {
    static GPU_ARG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:-L|-q|-x|--list-gpus|--query|--query-(?:gpu|compute-apps)=[a-zA-Z0-9_.,-]+|--format=csv(?:,noheader|,nounits)*|-i|[0-9]+(?:,[0-9]+)*)$"
    ).unwrap()
    });
    if !command
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"_ .,:/@%+=\t-".contains(&b))
    {
        return false;
    }
    let mut args = command.split_ascii_whitespace();
    match args.next().unwrap_or_default() {
        "nvidia-smi" => args.all(|a| GPU_ARG.is_match(a)),
        "hostname" | "date" => args.next().is_none(),
        "ps" | "df" | "free" | "uptime" | "tail" | "head" | "ls" | "cat" | "pwd" | "whoami"
        | "uname" | "id" | "du" | "wc" | "stat" | "lsblk" | "lscpu" => true,
        _ => false,
    }
}

pub fn assess_ssh_command_risk(host: &SshHostProfile, command: &str) -> (bool, Vec<String>) {
    static DANGERS: LazyLock<Vec<(Regex, &str)>> = LazyLock::new(|| {
        [
            (
                r"\b(?:rm|rmdir|unlink|shred|mkfs(?:\.\w+)?|dd|wipefs|fdisk|parted|truncate)\b",
                "删除文件或改写存储",
            ),
            (r"\b(?:shutdown|reboot|poweroff|halt)\b", "关闭或重启系统"),
            (
                r"\bsystemctl\b[^;&|\n]*\b(?:restart|stop|disable|mask|isolate|reboot|poweroff)\b",
                "中断系统服务",
            ),
            (
                r"\bdocker(?:-compose)?\b[^;&|\n]*\b(?:rm|stop|down|kill|prune|restart)\b",
                "中断或删除容器",
            ),
            (
                r"\b(?:kill|pkill|killall)\s+(?:-s\s+)?-?(?:9|KILL|SIGKILL)\b",
                "强制终止进程",
            ),
            (
                r"\b(?:drop\s+(?:table|database|schema)|delete\s+from|truncate)\b",
                "删除数据库内容",
            ),
            (
                r"\b(?:chmod|chown|chgrp)\s+[^;&|\n]*(?:-[a-z]*R|--recursive)",
                "递归修改文件权限",
            ),
            (
                r"(?:>\s*/|\btee\b[^;&|\n]*\s/|\|\s*(?:sudo\s+)?(?:cp|mv|install)\b[^;&|\n]*\s/)",
                "写入绝对路径",
            ),
        ]
        .into_iter()
        .map(|(pattern, reason)| {
            let pattern = pattern.replace(r"\b", r"(?-u:\b)");
            (Regex::new(&format!("(?i){pattern}")).unwrap(), reason)
        })
        .collect()
    });
    if read_only(command) {
        return (false, vec![]);
    }
    let normalized = command
        .replace("\\\r\n", "")
        .replace("\\\n", "")
        .replace(['\'', '"', '\\'], "");
    let reasons: Vec<_> = DANGERS
        .iter()
        .filter(|(r, _)| r.is_match(&normalized))
        .map(|(_, reason)| (*reason).to_owned())
        .collect();
    if !reasons.is_empty() {
        return (true, reasons);
    }
    if host.env == "PROD" {
        (true, vec!["生产环境执行非白名单命令需要确认".into()])
    } else {
        (false, vec!["未识别为纯只读命令".into()])
    }
}

pub fn build_safe_ssh_args(
    host: &SshHostProfile,
    batch_mode: bool,
    remote_cmd: Option<&str>,
    connect_timeout_sec: Option<u32>,
) -> Result<Vec<String>, String> {
    validate_ssh_host(host)?;
    let mut args = Vec::new();
    if batch_mode {
        args.extend(["-o".into(), "BatchMode=yes".into()]);
    }
    if let Some(seconds) = connect_timeout_sec.filter(|n| *n != 0) {
        args.extend(["-o".into(), format!("ConnectTimeout={}", seconds.min(30))]);
    }
    let method = auth(host);
    let destination = if method == "ssh_config" {
        host.alias.clone()
    } else {
        if let Some(port) = host.port.filter(|n| *n != 22) {
            args.extend(["-p".into(), port.to_string()]);
        }
        if method == "identity_file" {
            if let Some(key) = &host.identity_file {
                args.extend(["-i".into(), key.clone()]);
            }
        }
        if method == "password" && !batch_mode {
            args.extend([
                "-o".into(),
                "PreferredAuthentications=password,keyboard-interactive".into(),
            ]);
        }
        let address = normalize_host(&host.host_name);
        match nonempty(&host.user) {
            Some(user) => format!("{user}@{address}"),
            None => address.into(),
        }
    };
    if let Some(jump) = nonempty(&host.proxy_jump) {
        args.extend(["-J".into(), jump.into()]);
    }
    args.extend(["--".into(), destination]);
    if let Some(cmd) = remote_cmd.filter(|s| !s.is_empty()) {
        args.push(cmd.into());
    }
    Ok(args)
}

fn split_args(input: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote = None;
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\'
            && chars
                .peek()
                .is_some_and(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '#'))
        {
            word.push(chars.next().unwrap());
        } else if let Some(delimiter) = quote {
            if c == delimiter {
                quote = None;
            } else {
                word.push(c);
            }
        } else if c == '#' {
            break;
        } else if matches!(c, '"' | '\'') {
            quote = Some(c);
        } else if c.is_whitespace() {
            if !word.is_empty() {
                words.push(std::mem::take(&mut word));
            }
        } else {
            word.push(c);
        }
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

struct HostBlock {
    patterns: Vec<(bool, Regex)>,
    options: HashMap<String, String>,
}

impl HostBlock {
    fn new(patterns: &[String]) -> Self {
        let patterns = patterns
            .iter()
            .filter_map(|pattern| {
                let negative = pattern.starts_with('!');
                let glob = regex::escape(pattern.strip_prefix('!').unwrap_or(pattern))
                    .replace(r"\*", ".*")
                    .replace(r"\?", ".");
                Some((negative, Regex::new(&format!("(?i)^{glob}$")).ok()?))
            })
            .collect();
        Self {
            patterns,
            options: HashMap::new(),
        }
    }

    fn matches(&self, alias: &str) -> bool {
        let mut matched = false;
        for (negative, regex) in &self.patterns {
            if regex.is_match(alias) {
                if *negative {
                    return false;
                }
                matched = true;
            }
        }
        matched
    }
}

fn environment(alias: &str, address: &str) -> String {
    let name = format!("{alias} {address}").to_ascii_lowercase();
    let mut env = "DEV";
    for word in name.split(|c: char| !c.is_ascii_alphabetic()) {
        match word {
            "prod" | "production" | "prd" | "online" | "master" | "live" => return "PROD".into(),
            "test" | "stage" | "staging" | "stg" | "qa" | "uat" => env = "TEST",
            _ => {}
        }
    }
    env.into()
}

fn merge_config(existing: &[SshHostProfile], config: &str) -> Vec<SshHostProfile> {
    static LINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(\w+)(?:\s*=\s*|\s+)(.*)$").unwrap());
    let mut merged = existing.to_vec();
    let mut seen: HashSet<_> = existing.iter().map(|h| h.alias.to_lowercase()).collect();
    let mut aliases = Vec::new();
    let mut blocks = vec![HostBlock::new(&["*".into()])];
    for line in config.lines() {
        let Some(m) = LINE.captures(line) else {
            continue;
        };
        let key = m[1].to_ascii_lowercase();
        let args = split_args(&m[2]);
        match key.as_str() {
            "host" => {
                blocks.push(HostBlock::new(&args));
                aliases.extend(
                    args.into_iter()
                        .filter(|s| !s.contains(['!', '*', '?']) && seen.insert(s.to_lowercase())),
                );
            }
            // Match may depend on local state. In particular, never run Match exec.
            "match" => blocks.push(HostBlock::new(&[])),
            "hostname" | "user" | "identityfile" | "port" if !args.is_empty() => {
                blocks
                    .last_mut()
                    .unwrap()
                    .options
                    .entry(key)
                    .or_insert_with(|| args.join(" "));
            }
            _ => {}
        }
    }
    for alias in aliases {
        let matching: Vec<_> = blocks.iter().filter(|b| b.matches(&alias)).collect();
        let option = |key: &str| matching.iter().find_map(|b| b.options.get(key)).cloned();
        let host_name = option("hostname")
            .unwrap_or_else(|| alias.clone())
            .replace("%h", &alias);
        merged.push(SshHostProfile {
            id: format!("ssh:{alias}"),
            env: environment(&alias, &host_name),
            alias,
            host_name,
            user: option("user"),
            identity_file: option("identityfile"),
            port: option("port")
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|n| *n > 0),
            auth_method: Some("ssh_config".into()),
            from_ssh_config: Some(true),
            group: "SSH Config".into(),
            pinned: false,
            presets: vec![],
            proxy_jump: None,
            has_saved_password: None,
            copy_password_on_connect: None,
            monitor_processes: None,
        });
    }
    merged
}

pub fn import_from_ssh_config(existing: &[SshHostProfile]) -> Vec<SshHostProfile> {
    let config =
        dirs::home_dir().and_then(|home| std::fs::read_to_string(home.join(".ssh/config")).ok());
    config.map_or_else(|| existing.to_vec(), |s| merge_config(existing, &s))
}

fn verified_args(
    host: &SshHostProfile,
    batch: bool,
    command: Option<&str>,
    seconds: Option<u32>,
) -> Result<Vec<String>, String> {
    if auth(host) != "identity_file" {
        return build_safe_ssh_args(host, batch, command, seconds);
    }
    let Some(raw) = nonempty(&host.identity_file).filter(|s| !s.trim().is_empty()) else {
        return Err("当前选择了「私钥文件登录」，请先选择私钥文件".into());
    };
    validate_ssh_host(host)?;
    let path = if raw.starts_with("~/") || raw.starts_with("~\\") {
        dirs::home_dir()
            .map(|p| p.join(&raw[2..]))
            .unwrap_or_else(|| PathBuf::from(raw))
    } else {
        PathBuf::from(raw)
    };
    let real = path
        .canonicalize()
        .map_err(|_| format!("SSH 私钥文件不存在: {raw}"))?;
    if !real.is_file() {
        return Err("SSH 私钥路径不是有效文件".into());
    }
    let path = real.to_string_lossy();
    #[cfg(windows)]
    let path = if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned()
    };
    let mut checked = host.clone();
    checked.identity_file = Some(path.to_string());
    build_safe_ssh_args(&checked, batch, command, seconds)
}

async fn read_stream(stream: impl AsyncRead + Unpin, limit: u64) -> io::Result<String> {
    let mut bytes = Vec::new();
    stream.take(limit + 1).read_to_end(&mut bytes).await?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::other("SSH 输出超出限制"));
    }
    Ok(String::from_utf8_lossy(&bytes).trim().into())
}

async fn execute(args: &[String], seconds: u64, limit: u64) -> io::Result<(i32, String, String)> {
    let mut cmd = Command::new(if cfg!(windows) { "ssh.exe" } else { "ssh" });
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()?;
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    timeout(Duration::from_secs(seconds), async {
        let (status, out, err) = tokio::try_join!(
            child.wait(),
            read_stream(stdout, limit),
            read_stream(stderr, limit)
        )?;
        Ok((status.code().unwrap_or(1), out, err))
    })
    .await
    .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "SSH 命令超时"))?
}

pub async fn test_connection(host: &SshHostProfile) -> (bool, u64, String) {
    let start = Instant::now();
    if let Err(e) = validate_ssh_host(host) {
        return (false, 0, e);
    }
    if auth(host) == "password" {
        if let Some(jump) = nonempty(&host.proxy_jump) {
            return (
                true,
                0,
                format!("已配置跳板机 {jump} + 密码模式，请直接点「一键连终端」登录"),
            );
        }
        let port = host.port.unwrap_or(22);
        let target = format!("{}:{port}", host.host_name);
        let connect = tokio::net::TcpStream::connect((normalize_host(&host.host_name), port));
        let (ok, message) = match timeout(Duration::from_secs(5), connect).await {
            Ok(Ok(_)) => (
                true,
                format!("端口 {target} 可达（密码模式请点「连终端」登录）"),
            ),
            Ok(Err(e)) => (false, format!("无法连接 {target}：{e}")),
            Err(_) => (false, format!("连接 {target} 超时")),
        };
        return (ok, start.elapsed().as_millis() as u64, message);
    }
    let args = match verified_args(host, true, Some("echo SELFT_OK"), Some(5)) {
        Ok(args) => args,
        Err(e) => return (false, 0, e),
    };
    let result = execute(&args, 7, 1024 * 1024).await;
    let ms = start.elapsed().as_millis() as u64;
    let error = match result {
        Ok((0, out, _)) if out.contains("SELFT_OK") => {
            return (true, ms, format!("免密认证成功 ({ms}ms)"))
        }
        Ok((_, _, err)) if !err.is_empty() => err,
        Ok(_) => "连接失败".into(),
        Err(e) => e.to_string(),
    };
    (false, ms, error.chars().take(180).collect())
}

pub async fn open_interactive_terminal(
    host: &SshHostProfile,
    command: Option<&str>,
    approved: bool,
) -> Value {
    let command = command.filter(|s| !s.is_empty());
    if let Some(cmd) = command {
        let (confirm, reasons) = assess_ssh_command_risk(host, cmd);
        if confirm && !approved {
            return json!({"ok": false, "blocked": true, "reasons": reasons});
        }
    }
    let mut args = match verified_args(host, false, command, None) {
        Ok(args) => args,
        Err(error) => return json!({"ok": false, "error": error}),
    };
    if command.is_some() {
        args.insert(0, "-t".into());
    }
    let title = format!("[{}] {}", host.env, host.alias).replace([';', '\r', '\n'], "");
    let mut wt = Command::new("wt.exe");
    wt.args(["new-tab", "--title", &title, "ssh.exe"])
        .args(args.iter().map(|a| a.replace(';', "\\;")))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if wt.spawn().is_ok() {
        return json!({"ok": true});
    }

    // Keep remote text out of PowerShell syntax, including typographic quotes.
    let payload = base64::engine::general_purpose::STANDARD.encode(json!(args).to_string());
    let script = format!(
        "$argv = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{payload}')) | ConvertFrom-Json\n& ssh.exe @argv"
    );
    let bytes: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    let mut ps = Command::new("powershell.exe");
    ps.args(["-NoProfile", "-NoExit", "-EncodedCommand", &encoded]);
    #[cfg(windows)]
    ps.creation_flags(0x00000010); // CREATE_NEW_CONSOLE for interactive login.
    match ps.spawn() {
        Ok(_) => json!({"ok": true}),
        Err(e) => json!({"ok": false, "error": e.to_string()}),
    }
}

pub async fn run_background_command(
    host: &SshHostProfile,
    command: &str,
    approved: bool,
) -> SshExecResult {
    let mut result = SshExecResult {
        host_id: host.id.clone(),
        command: command.into(),
        exit_code: None,
        stdout: String::new(),
        stderr: String::new(),
        duration_ms: 0,
        blocked: Some(true),
        block_reason: None,
    };
    if auth(host) == "password" {
        result.stderr = "密码登录主机无法静默后台执行，请点击「连终端」在交互终端中运行。".into();
        result.block_reason = Some("密码登录需交互终端".into());
        return result;
    }
    let (confirm, reasons) = assess_ssh_command_risk(host, command);
    if confirm && !approved {
        result.block_reason = Some(reasons.join("；"));
        return result;
    }
    let args = match verified_args(host, true, Some(command), Some(8)) {
        Ok(args) => args,
        Err(error) => {
            result.stderr = error.clone();
            result.block_reason = Some(error);
            return result;
        }
    };
    result.blocked = None;
    let start = Instant::now();
    let (code, out, err) = execute(&args, 25, 2 * 1024 * 1024)
        .await
        .unwrap_or_else(|e| (1, String::new(), e.to_string()));
    result.duration_ms = start.elapsed().as_millis() as u64;
    result.exit_code = Some(code);
    result.stdout = out;
    result.stderr = if code != 0 && err.is_empty() {
        format!("SSH 命令执行失败 ({code})")
    } else {
        err
    };
    result
}
