use crate::types::{
    AgentKind, AgentRun, ConflictAgentEntry, ConflictAlert, FocusModePatch, FocusModeState,
    IncomingRadarEvent, RadarConfidence, RadarCounts, RadarSnapshot, RadarSource, RadarStatus,
};
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

#[derive(Debug, Clone)]
pub struct RadarNotificationIntent {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub urgency: String,
    pub run_id: Option<String>,
}

fn normalize_effort(raw: &str) -> Option<String> {
    let value = raw.trim().to_lowercase();
    let compact = value.replace(|c: char| c == '-' || c == '_' || c.is_whitespace(), "");
    Some(match compact.as_str() {
        "off" | "disabled" => "none".into(),
        "min" => "minimal".into(),
        "med" => "medium".into(),
        "xhigh" | "extrahigh" => "xhigh".into(),
        "maximum" => "max".into(),
        _ if value.is_empty() => return None,
        _ => value,
    })
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
        None => String::new(),
    }
}

fn agy_label(base: &str) -> String {
    static GEMINI: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^gemini-(?:4-)?(neon|carbon|helium|hydrogen)(?:-tiered)?$").unwrap()
    });
    static CLAUDE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^claude-(opus|sonnet|haiku)-([0-9]+)-([0-9]+)$").unwrap());
    let id = base.to_ascii_lowercase();
    match id.as_str() {
        "gemini-pro-orchestrator-neon" => "Orchestrator (Neon)".into(),
        "gemini-pro-orchestrator" => "Orchestrator (Carbon)".into(),
        _ => {
            if let Some(m) = GEMINI.captures(&id) {
                format!("Gemini {}", capitalize(&m[1]))
            } else if let Some(m) = CLAUDE.captures(&id) {
                format!("Claude {} {}.{}", capitalize(&m[1]), &m[2], &m[3])
            } else {
                base.into()
            }
        }
    }
}

pub fn parse_model_and_effort(
    agent: &AgentKind,
    raw_model: Option<&str>,
    raw_effort: Option<&str>,
) -> (Option<String>, Option<String>, Option<String>) {
    static GPT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^gpt-([0-9]+(?:\.[0-9]+)*)(?:-(.+))?$").unwrap());
    let mut effort = raw_effort.and_then(normalize_effort);
    let Some(model) = raw_model.map(str::trim).filter(|m| !m.is_empty()) else {
        return (None, None, effort);
    };
    let label = match agent {
        AgentKind::Codex => GPT.captures(model).map_or_else(
            || model.to_owned(),
            |m| {
                let mut label = format!("GPT-{}", &m[1]);
                if let Some(suffix) = m.get(2) {
                    for word in suffix.as_str().split('-') {
                        label.push(' ');
                        label.push_str(&capitalize(word));
                    }
                }
                label
            },
        ),
        AgentKind::Agy => {
            let mut base = model;
            if let Some((prefix, suffix)) = model.rsplit_once('-') {
                let suffix = suffix.to_ascii_lowercase();
                if matches!(
                    suffix.as_str(),
                    "none"
                        | "minimal"
                        | "low"
                        | "medium"
                        | "high"
                        | "xhigh"
                        | "ultra"
                        | "persistent"
                        | "max"
                ) {
                    base = prefix;
                    effort.get_or_insert(suffix);
                }
            }
            agy_label(base)
        }
    };
    (Some(model.into()), Some(label), effort)
}

fn run_key(agent: &AgentKind, conversation: &str) -> String {
    let name = match agent {
        AgentKind::Agy => "agy",
        AgentKind::Codex => "codex",
    };
    format!("{name}:{conversation}")
}

fn rank(source: &RadarSource) -> u8 {
    match source {
        RadarSource::Managed | RadarSource::Hook => 3,
        RadarSource::Watcher => 2,
        RadarSource::Heuristic => 1,
    }
}

fn active(run: &AgentRun) -> bool {
    matches!(
        run.status,
        RadarStatus::Running | RadarStatus::NeedsAttention
    )
}

fn project_name(cwd: &str) -> Option<&str> {
    cwd.rsplit(['/', '\\']).find(|s| !s.is_empty())
}

// Compare paths lexically, including Windows paths received on a non-Windows host.
fn path_key(path: &str, cwd: &str) -> String {
    fn drive(s: &str) -> bool {
        s.as_bytes().get(1) == Some(&b':') && s.as_bytes()[0].is_ascii_alphabetic()
    }
    let full = if !cwd.is_empty() && !drive(path) && !path.starts_with(['/', '\\']) {
        format!("{cwd}/{path}").replace('\\', "/")
    } else {
        path.replace('\\', "/")
    };
    let prefix = if drive(&full) && full.as_bytes().get(2) == Some(&b'/') {
        &full[..3]
    } else if full.starts_with("//") {
        "//"
    } else if full.starts_with('/') {
        "/"
    } else {
        ""
    };
    let mut parts = Vec::new();
    for part in full[prefix.len()..].split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|s| *s != "..") => {
                parts.pop();
            }
            ".." if !prefix.is_empty() => {}
            _ => parts.push(part),
        }
    }
    let key = format!("{prefix}{}", parts.join("/"));
    if prefix == "/" {
        key
    } else {
        key.to_lowercase()
    }
}

struct GitState {
    branch: Option<String>,
    dirty_files: Vec<String>,
}

#[derive(Default)]
pub struct RadarEngine {
    // The bounded list retains insertion order for conflicts and equal timestamps.
    runs: Vec<AgentRun>,
    unknown_since: HashMap<String, i64>,
    git: HashMap<String, GitState>,
    focus: FocusModeState,
}

impl RadarEngine {
    pub fn new() -> Self {
        Self::default()
    }

    fn branch(&self, cwd: &str) -> Option<String> {
        self.git
            .get(&path_key(cwd, ""))
            .and_then(|g| g.branch.clone())
    }

    pub fn ingest(
        &mut self,
        event: IncomingRadarEvent,
    ) -> (AgentRun, Vec<RadarNotificationIntent>) {
        let id = run_key(&event.agent, &event.conversation_id);
        let now = event
            .timestamp
            .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
        let index = self.runs.iter().position(|r| r.id == id);
        let prev = index.map(|i| &self.runs[i]);
        let kind = event.event_type.as_str();
        let starting = matches!(kind, "turn_start" | "session_start");
        let different_turn = matches!(
            (prev.and_then(|r| r.turn_id.as_deref()), event.turn_id.as_deref()),
            (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() && a != b
        );
        let heuristic = event.source == RadarSource::Heuristic;
        let confidence = match event.source {
            RadarSource::Heuristic => RadarConfidence::Low,
            RadarSource::Watcher => RadarConfidence::High,
            _ => event.confidence.unwrap_or(RadarConfidence::High),
        };
        if let Some(old) = prev {
            if now < old.last_active_at || (different_turn && !starting) {
                return (old.clone(), vec![]);
            }
            if rank(&event.source) < rank(&old.source) {
                let watcher = event.source == RadarSource::Watcher;
                let new_turn = watcher
                    && kind == "turn_start"
                    && old.status != RadarStatus::Running
                    && now > old.last_active_at
                    && (different_turn
                        || old.turn_id.as_deref().unwrap_or_default().is_empty()
                        || event.turn_id.as_deref().unwrap_or_default().is_empty());
                if watcher
                    && old.status == RadarStatus::Running
                    && matches!(kind, "heartbeat" | "turn_start")
                {
                    let (model, label, effort) = parse_model_and_effort(
                        &event.agent,
                        event.model.as_deref(),
                        event.reasoning_effort.as_deref(),
                    );
                    let mut run = old.clone();
                    run.model = run.model.or(model);
                    run.model_label = run.model_label.or(event.model_label).or(label);
                    run.reasoning_effort = run.reasoning_effort.or(effort);
                    run.client_surface = run.client_surface.or(event.client_surface);
                    if run.cwd.as_deref().unwrap_or_default().is_empty() {
                        if let Some(cwd) = event.cwd.filter(|s| !s.is_empty()) {
                            if let Some(name) = project_name(&cwd) {
                                run.project = name.into();
                            }
                            run.branch = self.branch(&cwd);
                            run.cwd = Some(cwd);
                        }
                    }
                    self.runs[index.unwrap()] = run.clone();
                    return (run, vec![]);
                }
                if !new_turn && !(heuristic && kind == "turn_cancel") {
                    return (old.clone(), vec![]);
                }
            }
            if kind == "turn_cancel" {
                let run = old.clone();
                self.dismiss(&id);
                return (run, vec![]);
            }
        }

        let keep_high = confidence == RadarConfidence::Low
            && prev.is_some_and(|r| r.confidence == RadarConfidence::High);
        let reset = !keep_high
            && (different_turn
                || (starting && !prev.is_some_and(|r| r.status == RadarStatus::Running)));
        if !reset && kind == "turn_complete" {
            if let Some(old) = prev.filter(|r| r.status == RadarStatus::CompletedUnseen) {
                return (old.clone(), vec![]);
            }
        }
        let continuing = prev.filter(|_| !reset);
        let old_model = prev.and_then(|r| r.model.as_deref());
        let (model, label, effort) = if event.model.is_some() || event.reasoning_effort.is_some() {
            parse_model_and_effort(
                &event.agent,
                event.model.as_deref().or(old_model),
                event
                    .reasoning_effort
                    .as_deref()
                    .or_else(|| continuing.and_then(|r| r.reasoning_effort.as_deref())),
            )
        } else {
            (None, None, prev.and_then(|r| r.reasoning_effort.clone()))
        };
        let cwd = event.cwd.or_else(|| prev.and_then(|r| r.cwd.clone()));
        let dir = cwd.as_deref().unwrap_or_default();
        let project = project_name(dir).unwrap_or("未知项目").to_owned();
        let mut files = continuing
            .filter(|r| {
                r.cwd == cwd
                    || path_key(r.cwd.as_deref().unwrap_or_default(), "") == path_key(dir, "")
            })
            .map(|r| r.touched_files.clone())
            .unwrap_or_default();
        if let Some(file) = event.file_path.filter(|s| !s.is_empty()) {
            let key = path_key(&file, dir);
            files.retain(|f| path_key(f, dir) != key);
            files.push(file);
            files.drain(..files.len().saturating_sub(30));
        }
        let mut run = AgentRun {
            id: id.clone(),
            agent: event.agent,
            conversation_id: event.conversation_id,
            turn_id: event
                .turn_id
                .or_else(|| continuing.and_then(|r| r.turn_id.clone())),
            source: if keep_high {
                prev.unwrap().source.clone()
            } else {
                event.source
            },
            client_surface: event
                .client_surface
                .or_else(|| prev.and_then(|r| r.client_surface.clone())),
            model: model.or_else(|| old_model.map(str::to_owned)),
            model_label: event
                .model_label
                .or(label.filter(|_| event.model.is_some_and(|s| !s.is_empty())))
                .or_else(|| prev.and_then(|r| r.model_label.clone())),
            reasoning_effort: effort,
            context_remaining_percent: event
                .context_remaining_percent
                .or_else(|| prev.and_then(|r| r.context_remaining_percent)),
            title: event
                .title
                .or_else(|| prev.map(|r| r.title.clone()))
                .unwrap_or_else(|| project.clone()),
            project,
            branch: if dir.is_empty() {
                None
            } else {
                self.branch(dir)
            },
            cwd,
            phase: None,
            last_tool: event
                .tool_name
                .or_else(|| continuing.and_then(|r| r.last_tool.clone())),
            touched_files: files,
            status: RadarStatus::Running,
            reason: None,
            fully_idle: Some(false),
            confidence: if keep_high {
                RadarConfidence::High
            } else {
                confidence.clone()
            },
            started_at: continuing.map_or(now, |r| r.started_at),
            last_active_at: now,
            completed_at: None,
            expires_at: None,
        };
        if kind == "turn_cancel" {
            return (run, vec![]);
        }
        if kind == "heartbeat" {
            run.phase = prev
                .filter(|r| r.fully_idle == Some(false) && r.status == RadarStatus::Running)
                .and_then(|r| r.phase.clone());
        }
        self.unknown_since.remove(&id);
        let mut notifications = Vec::new();
        let name = if run.agent == AgentKind::Agy {
            "AGY"
        } else {
            "Codex"
        };
        let title = format!("{name} · {}", run.project);
        match kind {
            "permission_request" | "turn_error" => {
                let phase = if kind == "turn_error" {
                    "执行出错"
                } else {
                    "等待授权"
                };
                run.status = RadarStatus::NeedsAttention;
                run.phase = Some(phase.into());
                run.reason = event.termination_reason.or_else(|| run.phase.clone());
                notifications.push(RadarNotificationIntent {
                    kind: "needs_attention".into(),
                    title,
                    body: phase.into(),
                    urgency: "critical".into(),
                    run_id: Some(id.clone()),
                });
            }
            "turn_complete" if event.fully_idle == Some(false) => {
                run.phase = Some("后台任务运行中".into())
            }
            "turn_complete" if !heuristic && confidence == RadarConfidence::High => {
                run.status = RadarStatus::CompletedUnseen;
                run.fully_idle = Some(true);
                run.completed_at = Some(now);
                run.expires_at = Some(now.saturating_add(self.focus.completed_ttl_ms));
                if self.focus.enabled {
                    self.focus.suppressed_count += 1;
                } else {
                    notifications.push(RadarNotificationIntent {
                        kind: "completed".into(),
                        title,
                        body: "已完成".into(),
                        urgency: "normal".into(),
                        run_id: Some(id.clone()),
                    });
                }
            }
            _ => {}
        }
        if let Some(i) = index {
            self.runs[i].clone_from(&run);
        } else {
            self.runs.push(run.clone());
            self.enforce_bounds();
        }
        if run.status == RadarStatus::CompletedUnseen
            && self.focus.notify_when_all_done
            && !self.runs.iter().any(active)
        {
            notifications.push(RadarNotificationIntent {
                kind: "all_done".into(),
                title: "全部任务".into(),
                body: "已完成".into(),
                urgency: "normal".into(),
                run_id: None,
            });
            self.focus.notify_when_all_done = false;
        }
        (run, notifications)
    }

    fn enforce_bounds(&mut self) {
        if self.runs.len() <= 200 {
            return;
        }
        // The TS engine evicts before applying the incoming event's final status.
        let candidate = self
            .runs
            .iter()
            .enumerate()
            .min_by_key(|(i, r)| {
                let rank = match r.status {
                    RadarStatus::CompletedUnseen if *i + 1 < self.runs.len() => 0,
                    RadarStatus::Unknown => 1,
                    _ => 2,
                };
                (rank, r.last_active_at)
            })
            .unwrap()
            .1
            .id
            .clone();
        self.dismiss(&candidate);
    }

    pub fn rekey_run(&mut self, agent: &AgentKind, old_id: &str, new_id: &str) -> bool {
        if old_id.is_empty() || new_id.is_empty() || old_id == new_id {
            return false;
        }
        let old_key = run_key(agent, old_id);
        let Some(index) = self.runs.iter().position(|r| r.id == old_key) else {
            return false;
        };
        let mut old = self.runs.remove(index);
        self.unknown_since.remove(&old_key);
        let key = run_key(agent, new_id);
        let target = if let Some(target) = self.runs.iter_mut().find(|r| r.id == key) {
            target.started_at = target.started_at.min(old.started_at);
            target.last_active_at = target.last_active_at.max(old.last_active_at);
            target.touched_files.append(&mut old.touched_files);
            if target.title.is_empty() {
                target.title = old.title;
            }
            target.cwd = target.cwd.take().or(old.cwd);
            target.branch = target.branch.take().or(old.branch);
            target.last_tool = target.last_tool.take().or(old.last_tool);
            target.client_surface = target.client_surface.take().or(old.client_surface);
            target.model = target.model.take().or(old.model);
            target.model_label = target.model_label.take().or(old.model_label);
            target.reasoning_effort = target.reasoning_effort.take().or(old.reasoning_effort);
            target.context_remaining_percent = target
                .context_remaining_percent
                .or(old.context_remaining_percent);
            if old.source == RadarSource::Managed || rank(&old.source) > rank(&target.source) {
                target.source = old.source;
            }
            if old.confidence == RadarConfidence::High {
                target.confidence = old.confidence;
            }
            target
        } else {
            old.id = key;
            old.conversation_id = new_id.into();
            self.runs.push(old);
            self.runs.last_mut().unwrap()
        };
        let cwd = target.cwd.as_deref().unwrap_or_default();
        let mut seen = HashSet::new();
        target
            .touched_files
            .retain(|file| seen.insert(path_key(file, cwd)));
        target
            .touched_files
            .drain(..target.touched_files.len().saturating_sub(30));
        true
    }

    pub fn dismiss(&mut self, run_id: &str) -> bool {
        let Some(i) = self.runs.iter().position(|r| r.id == run_id) else {
            return false;
        };
        let run = self.runs.remove(i);
        self.unknown_since.remove(run_id);
        if let Some(cwd) = run.cwd.filter(|s| !s.is_empty()) {
            let key = path_key(&cwd, "");
            if !self
                .runs
                .iter()
                .any(|r| r.cwd.as_ref().is_some_and(|s| path_key(s, "") == key))
            {
                self.git.remove(&key);
            }
        }
        true
    }

    pub fn dismiss_completed(&mut self) -> usize {
        let ids: Vec<_> = self
            .runs
            .iter()
            .filter(|r| r.status == RadarStatus::CompletedUnseen)
            .map(|r| r.id.clone())
            .collect();
        for id in &ids {
            self.dismiss(id);
        }
        ids.len()
    }

    pub fn sweep(&mut self, now: i64) -> (Vec<String>, Vec<String>) {
        let mut removed = Vec::new();
        let mut unknown = Vec::new();
        for run in &mut self.runs {
            let since = self
                .unknown_since
                .get(&run.id)
                .copied()
                .unwrap_or(run.last_active_at);
            let stale_after = if run.source == RadarSource::Heuristic {
                1_800_000
            } else {
                43_200_000
            };
            if (run.status == RadarStatus::CompletedUnseen
                && run.expires_at.is_some_and(|t| t <= now))
                || (run.status == RadarStatus::Unknown && now.saturating_sub(since) > 600_000)
            {
                removed.push(run.id.clone());
            } else if active(run) && now.saturating_sub(run.last_active_at) > stale_after {
                run.status = RadarStatus::Unknown;
                self.unknown_since.insert(run.id.clone(), now);
                unknown.push(run.id.clone());
            }
        }
        for id in &removed {
            self.dismiss(id);
        }
        (removed, unknown)
    }

    pub fn update_git_dirty(
        &mut self,
        cwd: &str,
        branch: Option<String>,
        dirty_files: Vec<String>,
    ) {
        let key = path_key(cwd, "");
        for run in &mut self.runs {
            if run
                .cwd
                .as_ref()
                .is_some_and(|s| !s.is_empty() && path_key(s, "") == key)
            {
                run.branch.clone_from(&branch);
            }
        }
        self.git.insert(
            key,
            GitState {
                branch,
                dirty_files,
            },
        );
    }

    pub fn set_focus_mode(&mut self, patch: FocusModePatch) -> (FocusModeState, usize) {
        let focus = &mut self.focus;
        let flushed = if focus.enabled && patch.enabled == Some(false) {
            std::mem::take(&mut focus.suppressed_count)
        } else {
            0
        };
        focus.enabled = patch.enabled.unwrap_or(focus.enabled);
        focus.notify_when_all_done = patch
            .notify_when_all_done
            .unwrap_or(focus.notify_when_all_done);
        focus.completed_ttl_ms = patch.completed_ttl_ms.unwrap_or(focus.completed_ttl_ms);
        focus.sound_enabled = patch.sound_enabled.unwrap_or(focus.sound_enabled);
        (focus.clone(), flushed)
    }

    fn conflicts(&self, now: i64) -> Vec<ConflictAlert> {
        let mut groups: HashMap<String, Vec<&AgentRun>> = HashMap::new();
        let mut keys = Vec::new();
        for run in self.runs.iter().filter(|r| active(r)) {
            if let Some(dir) = run.cwd.as_deref().filter(|s| !s.is_empty()) {
                let key = path_key(dir, "");
                groups
                    .entry(key.clone())
                    .or_insert_with(|| {
                        keys.push(key);
                        Vec::new()
                    })
                    .push(run);
            }
        }
        let mut alerts = Vec::new();
        for key in keys {
            let group = &groups[&key];
            if group.len() < 2 {
                continue;
            }
            let first = group[0];
            let mut files: HashMap<String, &String> = HashMap::new();
            let mut overlap = Vec::new();
            for run in group {
                for file in &run.touched_files {
                    let name = path_key(file, run.cwd.as_deref().unwrap_or_default());
                    if let Some(&original) = files.get(&name) {
                        if !overlap.contains(original) {
                            overlap.push(original.clone());
                        }
                    } else {
                        files.insert(name, file);
                    }
                }
            }
            if overlap.is_empty() && group.iter().all(|r| r.agent == first.agent) {
                continue;
            }
            let git = self.git.get(&key);
            alerts.push(ConflictAlert {
                id: format!("conflict:{key}"),
                project: first.project.clone(),
                cwd: first.cwd.clone().unwrap_or(key),
                branch: git.and_then(|g| g.branch.clone()),
                agents: group
                    .iter()
                    .map(|r| ConflictAgentEntry {
                        agent: r.agent.clone(),
                        run_id: r.id.clone(),
                        title: r.title.clone(),
                        touched_files: r.touched_files.clone(),
                    })
                    .collect(),
                severity: if overlap.is_empty() { "medium" } else { "high" }.into(),
                overlapping_files: overlap,
                git_dirty_files: git.map(|g| g.dirty_files.clone()).unwrap_or_default(),
                detected_at: now,
            });
        }
        alerts
    }

    pub fn get_snapshot(&self, now: i64) -> RadarSnapshot {
        let mut runs = self.runs.clone();
        runs.sort_by_key(|r| std::cmp::Reverse(r.last_active_at));
        let counts = RadarCounts {
            running: runs
                .iter()
                .filter(|r| r.status == RadarStatus::Running)
                .count(),
            needs_attention: runs
                .iter()
                .filter(|r| r.status == RadarStatus::NeedsAttention)
                .count(),
            completed_unseen: runs
                .iter()
                .filter(|r| r.status == RadarStatus::CompletedUnseen)
                .count(),
            total: runs.len(),
        };
        RadarSnapshot {
            runs,
            counts,
            conflicts: self.conflicts(now),
            focus: self.focus.clone(),
        }
    }
}
