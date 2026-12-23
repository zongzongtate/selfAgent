use serde_json::{json, Value};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;
use tokio::time::timeout;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

async fn git(cwd: &str, args: &[&str], seconds: u64) -> Result<String, String> {
    let mut command = Command::new("git");
    command.current_dir(cwd).args(args).stdin(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    let mut command = tokio::process::Command::from(command);
    let output = timeout(
        Duration::from_secs(seconds),
        command.kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| "Git 命令超时".to_owned())?
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(if error.trim().is_empty() {
            output.status.to_string()
        } else {
            error.trim().into()
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub async fn inspect_workspace(cwd: &str) -> (bool, Option<String>, Vec<String>) {
    if !Path::new(cwd).is_dir() {
        return (false, None, vec![]);
    }
    let Ok(status) = git(cwd, &["status", "--porcelain", "--branch"], 4).await else {
        return (false, None, vec![]);
    };
    let mut branch = None;
    let mut files = Vec::new();
    for line in status.lines() {
        if let Some(header) = line.strip_prefix("## ") {
            let name = header.trim().split("...").next().unwrap_or_default();
            branch = Some(
                name.strip_prefix("No commits yet on ")
                    .unwrap_or(name)
                    .into(),
            );
        } else if let Some(file) = line.get(3..).filter(|s| !s.is_empty()) {
            files.push(file.trim().into());
            if files.len() == 60 {
                break;
            }
        }
    }
    (true, branch, files)
}

pub async fn get_git_diff_summary(cwd: &str) -> String {
    if !Path::new(cwd).exists() {
        return "目录不存在".into();
    }
    let status = git(cwd, &["status", "-sb"], 4).await.unwrap_or_default();
    let diff = git(cwd, &["diff", "--stat"], 4).await.unwrap_or_default();
    let summary = format!("{}\n\n{}", status.trim(), diff.trim());
    if summary.trim().is_empty() {
        "工作区干净，无未提交变更。".into()
    } else {
        summary.trim().into()
    }
}

pub async fn create_worktree(cwd: &str, branch_name: &str) -> Value {
    if !Path::new(cwd).is_dir() {
        return json!({"ok": false, "error": "工作目录不存在"});
    }
    let branch: String = branch_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    if branch.is_empty() || branch.starts_with('-') {
        return json!({"ok": false, "error": "分支名不合法"});
    }
    let Ok(repo) = std::path::absolute(cwd) else {
        return json!({"ok": false, "error": "工作目录不存在"});
    };
    let Some(name) = repo.file_name() else {
        return json!({"ok": false, "error": "工作目录不合法"});
    };
    let target = repo.with_file_name(format!(
        "{}-{}",
        name.to_string_lossy(),
        branch.replace('/', "-")
    ));
    let path = target.to_string_lossy();
    match git(cwd, &["worktree", "add", "-b", &branch, "--", &path], 10).await {
        Ok(_) => json!({"ok": true, "path": path}),
        Err(error) => json!({"ok": false, "error": error}),
    }
}
