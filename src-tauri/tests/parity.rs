use self_tool_lib::{git::*, quota::*, radar::*, ssh::*, templates::*, types::*, widgets::*};
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("selftool-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn local_http() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let server = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}/prefix/v1/?q=unused", server.local_addr().unwrap());
    let reply = tokio::spawn(async move {
        let (mut socket, _) = server.accept().await.unwrap();
        let mut buffer = [0; 2048];
        let n = socket.read(&mut buffer).await.unwrap();
        let req = String::from_utf8_lossy(&buffer[..n]).to_ascii_lowercase();
        assert!(req.starts_with("get /prefix/v1/usage http/1.1"));
        assert!(req.contains("authorization: bearer fake-test"));
        let body = r#"{"weekly_limit":10,"weekly_remaining":7}"#;
        socket
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
    });
    let svc = QuotaService::new();
    let (ok, r) = svc
        .query_sub2api_usage(&url, "fake-test", None, Some("gpt-6.3-astra"), None)
        .await;
    assert!(ok, "{:?}", r.error);
    assert_eq!(r.buckets[0].remaining_percent, 70);
    reply.await.unwrap();
    let (ok, r) = svc
        .query_sub2api_usage("file:///invalid", "fake-test", None, None, None)
        .await;
    assert!(!ok);
    assert!(!json!(r).to_string().contains("fake-test"));
}

#[tokio::test]
async fn cached_rollout() {
    let dir = TempDirGuard::new();
    let sessions = dir.0.join("sessions/2026/12/23");
    fs::create_dir_all(&sessions).unwrap();
    fs::write(
        dir.0.join("config.toml"),
        "model_provider='demo'\n[model_providers.demo]\nname='relay.example'",
    )
    .unwrap();
    let path = sessions.join("test.jsonl");
    fs::write(
        &path,
        format!(
            "{}\n{}\n{}\n{{broken",
            "x".repeat(70000),
            json!({"type":"turn_context","payload":{"model":"gpt-6.3-astra","collaboration_mode":{"settings":{"reasoning_effort":"extra-high"}}}}),
            json!({"type":"event_msg","payload":{"type":"token_count","rate_limits":{"secondary":{"used_percent":33}}}})
        ),
    )
    .unwrap();
    let prev_codex_home = std::env::var_os("CODEX_HOME");
    std::env::set_var("CODEX_HOME", &dir.0);
    let svc = QuotaService::new();
    assert_eq!(svc.get_suggested_sub2api_url(), "https://relay.example");
    assert!(svc.get_cached().await.is_none());
    let cfg = Some(Sub2ApiQuotaConfig::default());
    let a = svc.get_snapshot(false, None, cfg.clone(), None).await;
    assert_eq!(a.codex.buckets[0].remaining_percent, 67);
    assert_eq!(a.codex.active_reasoning_effort.as_deref(), Some("xhigh"));
    fs::write(&path, "{}").unwrap();
    assert_eq!(
        svc.get_snapshot(false, None, cfg.clone(), None)
            .await
            .codex
            .buckets
            .len(),
        1
    );
    assert!(svc
        .get_snapshot(true, None, cfg, None)
        .await
        .codex
        .buckets
        .is_empty());
    if let Some(prev) = prev_codex_home {
        std::env::set_var("CODEX_HOME", prev);
    } else {
        std::env::remove_var("CODEX_HOME");
    }
}

fn ev(kind: &str, id: &str, t: i64) -> IncomingRadarEvent {
    serde_json::from_value(
        json!({"agent":"codex","source":"hook","eventType":kind,"conversationId":id,"timestamp":t}),
    )
    .unwrap()
}

#[test]
fn models() {
    for (raw, label, effort) in [
        ("gemini-4-hydrogen-tiered-high", "Gemini Hydrogen", "high"),
        ("gemini-4-neon-xhigh", "Gemini Neon", "xhigh"),
        ("claude-opus-5-5-high", "Claude Opus 5.5", "high"),
        ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)", ""),
        ("new-family-MAX", "new-family", "max"),
    ] {
        let (_, l, e) = parse_model_and_effort(&AgentKind::Agy, Some(raw), None);
        assert_eq!(l.unwrap(), label);
        assert_eq!(e.unwrap_or_default(), effort);
    }
    let (_, l, e) =
        parse_model_and_effort(&AgentKind::Codex, Some(" gpt-6.3-astra "), Some("Extra_High"));
    assert_eq!(l.unwrap(), "GPT-6.3 Astra");
    assert_eq!(e.unwrap(), "xhigh");
}

#[test]
fn radar() {
    let mut r = RadarEngine::new();
    r.set_focus_mode(FocusModePatch {
        enabled: Some(true),
        notify_when_all_done: Some(true),
        completed_ttl_ms: Some(45),
        ..Default::default()
    });
    let (run, n) = r.ingest(IncomingRadarEvent {
        fully_idle: Some(false),
        ..ev("turn_complete", "x", 5)
    });
    assert_eq!(run.status, RadarStatus::Running);
    assert!(n.is_empty());
    let (run, _) = r.ingest(IncomingRadarEvent {
        source: RadarSource::Watcher,
        cwd: Some("D:/work".into()),
        model: Some("gpt-6.3-astra".into()),
        ..ev("heartbeat", "x", 8)
    });
    assert_eq!(run.last_active_at, 5);
    assert_eq!(run.model_label.unwrap(), "GPT-6.3 Astra");
    assert_eq!(
        r.ingest(IncomingRadarEvent {
            source: RadarSource::Watcher,
            ..ev("turn_complete", "x", 10)
        })
        .0
        .status,
        RadarStatus::Running
    );
    assert_eq!(r.ingest(ev("permission_request", "y", 8)).1[0].urgency, "critical");
    assert!(r.ingest(ev("turn_complete", "x", 10)).1.is_empty());
    assert_eq!(r.ingest(ev("turn_complete", "y", 11)).1[0].kind, "all_done");
    assert!(r.ingest(ev("turn_complete", "y", 12)).1.is_empty());
    assert_eq!(
        r.set_focus_mode(FocusModePatch {
            enabled: Some(false),
            ..Default::default()
        })
        .1,
        2
    );
    assert_eq!(r.sweep(55).0, ["codex:x"]);
    assert_eq!(r.dismiss_completed(), 1);
}

#[test]
fn conflicts_and_rekey() {
    let mut r = RadarEngine::new();
    r.ingest(IncomingRadarEvent {
        source: RadarSource::Managed,
        cwd: Some("D:\\Work\\Demo".into()),
        file_path: Some("src\\App.ts".into()),
        ..ev("tool_start", "x", 1)
    });
    r.ingest(IncomingRadarEvent {
        agent: AgentKind::Agy,
        cwd: Some("d:/work/demo/".into()),
        file_path: Some("D:/work/demo/src/./app.TS".into()),
        ..ev("tool_start", "y", 2)
    });
    r.update_git_dirty("d:/WORK/demo", Some("main".into()), vec!["dirty".into()]);
    let c = r.get_snapshot(100).conflicts.remove(0);
    assert_eq!(c.overlapping_files, ["src\\App.ts"]);
    assert_eq!(c.git_dirty_files, ["dirty"]);
    r.ingest(ev("turn_start", "z", 3));
    assert!(r.rekey_run(&AgentKind::Codex, "x", "z"));
    let s = r.get_snapshot(4);
    assert_eq!(s.counts.total, 2);
    assert_eq!(s.runs[0].source, RadarSource::Managed);
    for t in 5..=250 {
        r.ingest(ev("turn_start", &t.to_string(), t));
    }
    assert_eq!(r.get_snapshot(251).counts.total, 200);
    assert_eq!(r.sweep(43_201_000).1.len(), 200);
    assert_eq!(r.sweep(43_801_001).0.len(), 200);
}

#[test]
fn quota_config() {
    let config = r#"instructions = """
model = "private"
"""
model_provider = "my.relay"
model = 'gpt-5.4-codex'
model_reasoning_effort = "high"
[model_providers."my.relay"] # ok
name = "Relay #1" # display
experimental_bearer_token = "private"
[model_providers.other]
name = "private""#;
    assert_eq!(
        parse_codex_config_summary(config),
        (
            Some("my.relay".into()),
            Some("Relay #1".into()),
            Some("gpt-5.4-codex".into()),
            Some("high".into())
        )
    );
    let none = parse_codex_quota_metadata(
        config,
        Some(&json!({"primary":{"used_percent":30,"window_minutes":300}})),
        None,
        1,
    );
    assert!(!none.available);
    assert!(!json!(none).to_string().contains("private"));
    let report = parse_codex_quota_metadata(
        config,
        Some(&json!({"secondary":{"used_percent":10,"resets_at":1798070400}})),
        Some(("gpt-6.3-astra", Some("X-High"))),
        1,
    );
    assert_eq!(report.buckets[0].remaining_percent, 90);
    assert_eq!(
        report.buckets[0].reset_at.as_deref(),
        Some("2026-12-24T00:00:00.000Z")
    );
    assert_eq!(report.active_reasoning_effort.unwrap(), "xhigh");
}

#[test]
fn sub2api() {
    for data in [
        json!({"quota":{"7d":{"limit":50,"used":20}}}),
        json!({"quota":{"rate_limits":{"weekly":{"used_percent":40}}}}),
        json!({"rate_limits":[{"window":"5h"},{"window":"7d","limit":50,"used":20}]}),
        json!({"subscription":{"weekly_limit_usd":50,"weekly_usage_usd":20}}),
        json!({"weekly_limit":50,"weekly_remaining":30}),
    ] {
        assert_eq!(
            parse_sub2api_usage_json(&data, None, None, None, 0).buckets[0].remaining_percent,
            60
        );
    }
    let data = json!({"subscription":{"group_name":"Pro","weekly":{"limit":500,"remaining":354.8,"used":150}},"quota":{"limit":100,"remaining":7}});
    let report = parse_sub2api_usage_json(&data, None, None, None, 0);
    assert_eq!(
        report.buckets[0].detail.as_deref(),
        Some("剩余 $354.80 / $500.00")
    );
    assert!(
        parse_sub2api_usage_json(&json!({"balance":12.5}), None, None, None, 0)
            .note
            .unwrap()
            .contains("$12.50")
    );
}

#[test]
fn agy() {
    let raw = json!({"command":{"data":{"groups":[{"name":"Gemini Models","buckets":[null,{"window":"weekly","remaining_fraction":0.876,"reset_time":"2026-12-25T03:19:22Z"}]}]}}});
    let b = parse_agy_usage_output(&raw.to_string(), 0).buckets.remove(0);
    assert_eq!(b.group, "Gemini");
    assert_eq!(b.remaining_percent, 88);
    assert_eq!(b.reset_at.unwrap(), "2026-12-25T03:19:22Z");
    let b = parse_agy_usage_output(
        "Claude and GPT models\t5-Hour Limit Remaining\t0%\tinvalid\nOther\t15h\t55%",
        1,
    )
    .buckets;
    assert_eq!(b[0].window, "5h");
    assert_eq!(b[1].window, "other");
}

fn host() -> SshHostProfile {
    serde_json::from_value(
        json!({"id":"h","alias":"work","hostName":"dev.example","user":"me","env":"PROD"}),
    )
    .unwrap()
}

#[tokio::test]
async fn ssh() {
    let mut h = host();
    for cmd in [
        "ls -al",
        "nvidia-smi --query-gpu=memory.used --format=csv,noheader",
        "uptime",
    ] {
        assert!(!assess_ssh_command_risk(&h, cmd).0);
    }
    assert!(assess_ssh_command_risk(&h, "echo ok").0);
    h.env = "DEV".into();
    for cmd in [
        "ls && r'm' file",
        "docker compose down",
        "DROP TABLE users",
        "kill -9 1",
        "chmod -R 777 .",
        "echo a | sudo tee -a /etc/hosts",
    ] {
        assert!(assess_ssh_command_risk(&h, cmd).0, "{cmd}");
    }
    assert_eq!(
        open_interactive_terminal(&h, Some("reboot"), false).await["blocked"],
        true
    );
    h.identity_file = Some("~/.ssh/我的 key".into());
    h.proxy_jump = Some("jump@bastion:2222,ops@[2001:db8::5]:22".into());
    assert_eq!(
        build_safe_ssh_args(&h, false, None, None).unwrap(),
        [
            "-i",
            "~/.ssh/我的 key",
            "-J",
            "jump@bastion:2222,ops@[2001:db8::5]:22",
            "--",
            "me@dev.example"
        ]
    );
    for s in [
        "bad host",
        "user@@host",
        "-bad",
        "host:0",
        "host:65536",
        "host,-bad",
        "[:::]:22",
        "$(calc)",
    ] {
        h.proxy_jump = Some(s.into());
        assert!(validate_ssh_host(&h).is_err(), "{s}");
    }
    h.auth_method = Some("password".into());
    assert_eq!(
        run_background_command(&h, "ls", true).await.blocked,
        Some(true)
    );
}

#[test]
fn template() {
    let out = resolve_template(
        "{{ git.branch }} {{clipboard}} {{missing}} {{constructor}}",
        "$&{{project}}",
        &Default::default(),
        Some("main"),
    );
    assert_eq!(
        out["rendered"],
        "main $&{{project}} {{missing}} {{constructor}}"
    );
    assert_eq!(out["vars"].as_object().unwrap().len(), 10);
}

#[test]
fn widget() {
    let dir = TempDirGuard::new();
    let svc = WidgetService::new(dir.0.clone());
    let mut manifest = json!({"id":"sys_1-a","name":"System","version":"1.0.0","apiVersion":1,"entry":"ui/index.html","defaultSize":{"w":2,"h":12},"permissions":["tasks.read","notify","notify"]});
    let install = svc.install_widget(manifest.clone(), "<!DOCTYPE html><html>test</html>".into());
    assert_eq!(install["ok"], true, "{install}");
    let html = install["widget"]["htmlContent"].as_str().unwrap();
    assert!(html.find("Content-Security-Policy").unwrap() < html.find("<html>").unwrap());
    let path = dir.0.join("sys_1-a/manifest.json");
    manifest["permissions"] = json!(["notify", "ssh.read"]);
    fs::write(&path, manifest.to_string()).unwrap();
    assert_eq!(svc.list_widgets()[0].manifest.permissions, ["notify"]);
    fs::write(dir.0.join("sys_1-a/approved-permissions.json"), "invalid").unwrap();
    assert!(svc.list_widgets()[0].manifest.permissions.is_empty());
    for entry in [
        "../index.html",
        "C:/index.html",
        "aux.html",
        "//server/x.html",
        "foo\\a.html",
        "%2e%2e/a.html",
    ] {
        manifest["entry"] = Value::from(entry);
        assert_eq!(svc.install_widget(manifest.clone(), "bad".into())["ok"], false);
    }
    assert_eq!(svc.remove_widget("../")["ok"], false);
    assert_eq!(svc.remove_widget("sys_1-a")["ok"], true);
    assert!(svc.list_widgets().is_empty());
}

#[tokio::test]
async fn git_test() {
    let dir = TempDirGuard::new();
    let cwd = dir.0.to_str().unwrap();
    for args in [
        vec!["init", "-q", "-b", "main"],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "-qm",
            "base",
        ],
    ] {
        let mut command = std::process::Command::new("git");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        assert!(command.current_dir(&dir.0).args(args).status().unwrap().success());
    }
    fs::write(dir.0.join("file.txt"), "x").unwrap();
    assert_eq!(
        inspect_workspace(cwd).await,
        (true, Some("main".into()), vec!["file.txt".into()])
    );
    assert!(get_git_diff_summary(cwd).await.contains("file.txt"));
    let result = create_worktree(cwd, "feature/test").await;
    assert_eq!(result["ok"], true, "{result}");
    let wt_path = result["path"].as_str().unwrap().to_string();
    assert_eq!(inspect_workspace(&wt_path).await.1.unwrap(), "feature/test");
    let _ = fs::remove_dir_all(&wt_path);
}
