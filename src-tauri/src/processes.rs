use crate::ssh;
use crate::types::{LanHubConfig, ProcessInfo, SshHostProfile};
use base64::Engine;
use std::process::Stdio;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn categorize_process(name: &str, cmd: &str) -> String {
    let lower = format!("{} {}", name.to_lowercase(), cmd.to_lowercase());
    if lower.contains("codex") || lower.contains("antigravity") || lower.contains("agy") {
        return "agent".into();
    }
    if lower.contains("python") || lower.contains("uvicorn") || lower.contains("pytest") {
        return "python".into();
    }
    if lower.contains("node") || lower.contains("vite") || lower.contains("tsx") {
        return "node".into();
    }
    if lower.contains("cargo") || lower.contains("rustc") || lower.contains("webpack") || lower.contains("tsc") {
        return "build".into();
    }
    if lower.contains("docker") || lower.contains("containerd") {
        return "docker".into();
    }
    if lower.contains("ssh") {
        return "ssh".into();
    }
    if lower.contains("nginx") || lower.contains("postgres") || lower.contains("redis") {
        return "server".into();
    }
    "other".into()
}

fn encode_ps_utf16(script: &str) -> String {
    let utf16: Vec<u8> = script
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

pub async fn list_local_processes() -> Vec<ProcessInfo> {
    let ps = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $list = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, CreationDate, WorkingSetSize
  $list | ForEach-Object {
    [PSCustomObject]@{
      pid = [int]$_.ProcessId
      ppid = [int]$_.ParentProcessId
      name = [string]$_.Name
      cmd = [string]($_.CommandLine)
      ct = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString("o") } else { "" }
      mem = [math]::Round(([double]$_.WorkingSetSize) / 1MB, 1)
    }
  } | ConvertTo-Json -Compress -Depth 3
} catch {
  Get-Process | ForEach-Object {
    [PSCustomObject]@{
      pid = [int]$_.Id
      ppid = 0
      name = [string]($_.ProcessName + ".exe")
      cmd = ""
      ct = ""
      mem = [math]::Round(([double]$_.WorkingSet64) / 1MB, 1)
    }
  } | ConvertTo-Json -Compress -Depth 3
}
"#;

    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-EncodedCommand", &encode_ps_utf16(ps)])
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let Some(out) = tokio::time::timeout(std::time::Duration::from_secs(7), cmd.output())
        .await
        .ok()
        .and_then(|r| r.ok())
    else {
        return vec![];
    };

    let raw = String::from_utf8_lossy(&out.stdout);
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return vec![];
    }

    let parsed: serde_json::Value = match serde_json::from_str(trimmed) {
        Ok(v) => v,
        Err(_) => return vec![],
    };

    let rows: Vec<&serde_json::Value> = match &parsed {
        serde_json::Value::Array(arr) => arr.iter().collect(),
        serde_json::Value::Object(_) => vec![&parsed],
        _ => return vec![],
    };

    let host_name = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "本机".into());
    let mut result = Vec::with_capacity(rows.len());
    for r in rows {
        let pid = r.get("pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
        if pid == 0 {
            continue;
        }
        let ppid = r.get("ppid").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
        let name = r
            .get("name")
            .and_then(|x| x.as_str())
            .unwrap_or("unknown")
            .to_string();
        let command_line = r
            .get("cmd")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .chars()
            .take(500)
            .collect::<String>();
        let create_time = r
            .get("ct")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let memory_mb = r.get("mem").and_then(|x| x.as_f64());
        let category = categorize_process(&name, &command_line);

        result.push(ProcessInfo {
            key: format!("local:{pid}:{create_time}"),
            device_id: "local".into(),
            device_name: host_name.clone(),
            provider: "local".into(),
            pid,
            parent_pid: ppid,
            create_time,
            name,
            command_line,
            category,
            project_guess: None,
            cpu_percent: None,
            memory_mb,
            elapsed_sec: None,
        });
    }
    result
}

pub async fn list_all_processes(hosts: &[SshHostProfile], lan_hub: &LanHubConfig) -> Vec<ProcessInfo> {
    let mut all = list_local_processes().await;

    // Optional SSH hosts with monitorProcesses enabled
    for host in hosts.iter().filter(|h| h.monitor_processes == Some(true)).take(3) {
        let res = ssh::run_background_command(
            host,
            "ps -eo pid,ppid,comm,args --no-headers | head -n 80",
            true,
        )
        .await;
        if res.exit_code == Some(0) {
            for line in res.stdout.lines() {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() < 3 {
                    continue;
                }
                let Ok(pid) = parts[0].parse::<u32>() else { continue };
                let ppid = parts[1].parse::<u32>().unwrap_or(0);
                let name = parts[2].to_string();
                let cmd = parts[3..].join(" ");
                let category = categorize_process(&name, &cmd);
                all.push(ProcessInfo {
                    key: format!("ssh:{}:{pid}:", host.id),
                    device_id: host.id.clone(),
                    device_name: format!("SSH · {}", host.alias),
                    provider: "ssh".into(),
                    pid,
                    parent_pid: ppid,
                    create_time: String::new(),
                    name,
                    command_line: cmd,
                    category,
                    project_guess: None,
                    cpu_percent: None,
                    memory_mb: None,
                    elapsed_sec: None,
                });
            }
        }
    }

    // Optional LAN Hub HTTP API
    if lan_hub.enabled && !lan_hub.endpoint_url.trim().is_empty() {
        if let Ok(client) = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(4))
            .build()
        {
            let mut req = client.get(lan_hub.endpoint_url.trim());
            if let Some(ref key) = lan_hub.api_key {
                if !key.trim().is_empty() {
                    req = req.bearer_auth(key.trim());
                }
            }
            if let Ok(resp) = req.send().await {
                if let Ok(val) = resp.json::<serde_json::Value>().await {
                    if let Some(arr) = val.as_array() {
                        for item in arr {
                            if let Ok(p) = serde_json::from_value::<ProcessInfo>(item.clone()) {
                                all.push(p);
                            }
                        }
                    }
                }
            }
        }
    }

    all
}

pub async fn terminate_local_process(
    pid: u32,
    expected_create_time: Option<&str>,
) -> serde_json::Value {
    if pid == 0 {
        return serde_json::json!({ "ok": false, "error": "非法 PID" });
    }
    if let Some(expected) = expected_create_time {
        if !expected.trim().is_empty() {
            let check = format!(
                "(Get-CimInstance Win32_Process -Filter 'ProcessId={pid}').CreationDate.ToUniversalTime().ToString('o')"
            );
            let mut cmd = tokio::process::Command::new("powershell.exe");
            cmd.args(["-NoProfile", "-EncodedCommand", &encode_ps_utf16(&check)])
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);
            if let Ok(out) = cmd.output().await {
                let actual = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !actual.is_empty() && actual != expected.trim() {
                    return serde_json::json!({ "ok": false, "error": "进程启动时间不匹配（PID 已复用），已取消终止" });
                }
            }
        }
    }

    let mut kill = tokio::process::Command::new("taskkill.exe");
    kill.args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    kill.creation_flags(CREATE_NO_WINDOW);

    match kill.output().await {
        Ok(out) if out.status.success() => serde_json::json!({ "ok": true }),
        Ok(out) => serde_json::json!({
            "ok": false,
            "error": String::from_utf8_lossy(&out.stderr).trim().to_string()
        }),
        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
    }
}
