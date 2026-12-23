use chrono::Local;
use regex::{Captures, Regex};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::LazyLock;

pub fn resolve_template(
    template: &str,
    clipboard_text: &str,
    overrides: &HashMap<String, String>,
    git_branch: Option<&str>,
) -> Value {
    static PLACEHOLDER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_.-]*)\s*\}\}").unwrap());
    let now = Local::now();
    let get = |key: &str| {
        overrides
            .get(key)
            .map(String::as_str)
            .filter(|v| !v.is_empty())
    };
    let cwd = get("cwd").map(str::to_owned).unwrap_or_else(|| {
        std::env::current_dir()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    let vars = json!({
        "clipboard": overrides.get("clipboard").map_or(clipboard_text, String::as_str),
        "project": get("project").unwrap_or("self-tool"),
        "cwd": cwd,
        "git.branch": get("git.branch").or(git_branch.filter(|s| !s.is_empty())).unwrap_or("detached"),
        "environment": get("environment").unwrap_or("DEV"),
        "date": now.format("%Y-%m-%d").to_string(),
        "time": now.format("%H:%M").to_string(),
        "ssh.host": get("ssh.host").unwrap_or_default(),
        "task.title": get("task.title").unwrap_or_default(),
        "selection": get("selection").unwrap_or_default(),
    });
    let rendered = PLACEHOLDER.replace_all(template, |m: &Captures<'_>| {
        vars[&m[1]].as_str().unwrap_or(&m[0]).to_owned()
    });
    json!({ "rendered": rendered, "vars": vars })
}
