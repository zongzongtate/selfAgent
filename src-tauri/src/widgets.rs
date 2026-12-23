use crate::types::{DiyWidgetDefaultSize, DiyWidgetManifest, LoadedDiyWidget};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use uuid::Uuid;

const GRANTS: &str = "approved-permissions.json";
const PERMISSIONS: &[&str] = &[
    "clipboard.read",
    "clipboard.write",
    "tasks.read",
    "processes.read",
    "radar.read",
    "ssh.read",
    "agy.ask",
    "notify",
];

fn reserved(name: &str) -> bool {
    static DEVICE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)").unwrap()
    });
    DEVICE.is_match(name)
}

fn valid_id(id: &str) -> bool {
    (2..=48).contains(&id.len())
        && !reserved(id)
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn safe_entry(entry: &str) -> bool {
    entry.ends_with(".html")
        && !entry.contains("..")
        && !entry.chars().any(|c| c < ' ' || "\\:%?#<>\"|*".contains(c))
        && entry
            .strip_prefix("./")
            .unwrap_or(entry)
            .split('/')
            .all(|part| {
                !part.is_empty() && part.trim() == part && !part.ends_with('.') && !reserved(part)
            })
}

fn validate(mut value: Value) -> Result<DiyWidgetManifest, Vec<String>> {
    if !value.is_object() {
        return Err(vec!["manifest 必须为对象".into()]);
    }
    let mut errors = Vec::new();
    if !value["id"].as_str().is_some_and(valid_id) {
        errors.push("id 格式无效".into());
    }
    for key in ["name", "version"] {
        if !value[key].as_str().is_some_and(|s| !s.trim().is_empty()) {
            errors.push(format!("{key} 不能为空"));
        }
    }
    if value["apiVersion"].as_f64() != Some(1.0) {
        errors.push("apiVersion 必须为 1".into());
    }
    if !value["entry"].as_str().is_some_and(safe_entry) {
        errors.push("entry 必须是安全的相对 .html 路径".into());
    }
    for key in ["description", "author"] {
        if value.get(key).is_some_and(|v| !v.is_string()) {
            errors.push(format!("{key} 必须是字符串"));
        }
    }
    if value.get("generatedByAgy").is_some_and(|v| !v.is_boolean()) {
        errors.push("generatedByAgy 必须是布尔值".into());
    }
    if !["w", "h"].iter().all(|&k| {
        value["defaultSize"][k]
            .as_f64()
            .is_some_and(|n| (2.0..=12.0).contains(&n) && n.fract() == 0.0)
    }) {
        errors.push("defaultSize.w 和 h 必须为 2 至 12 的整数".into());
    }
    if !value["permissions"].as_array().is_some_and(|list| {
        list.iter()
            .all(|p| p.as_str().is_some_and(|s| PERMISSIONS.contains(&s)))
    }) {
        errors.push("permissions 必须是授权范围内的权限数组".into());
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    value["apiVersion"] = json!(1);
    for key in ["w", "h"] {
        value["defaultSize"][key] = json!(value["defaultSize"][key].as_f64().unwrap() as u32);
    }
    let mut manifest: DiyWidgetManifest =
        serde_json::from_value(value).map_err(|e| vec![e.to_string()])?;
    let mut seen = HashSet::new();
    manifest.permissions.retain(|p| seen.insert(p.clone()));
    Ok(manifest)
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT, including junctions.
    }
    #[cfg(not(windows))]
    {
        meta.is_symlink()
    }
}

fn directory(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !is_link(&m))
}

fn read_file(dir: &Path, entry: &str) -> io::Result<String> {
    let mut path = dir.to_owned();
    for part in entry.strip_prefix("./").unwrap_or(entry).split('/') {
        path.push(part);
        if is_link(&path.symlink_metadata()?) {
            return Err(io::Error::other("检测到符号链接/目录联接逃逸，已拒绝加载"));
        }
    }
    let real = path.canonicalize()?;
    if !real.starts_with(dir.canonicalize()?) || !real.is_file() {
        return Err(io::Error::other("入口文件不存在或不安全"));
    }
    fs::read_to_string(real)
}

fn load(dir: &Path, id: &str) -> LoadedDiyWidget {
    let mut result = LoadedDiyWidget {
        manifest: DiyWidgetManifest {
            id: id.into(),
            name: id.into(),
            description: "Manifest 校验失败".into(),
            version: "0.0.0".into(),
            api_version: 1,
            entry: "index.html".into(),
            default_size: DiyWidgetDefaultSize { w: 4, h: 4 },
            permissions: Vec::new(),
            author: None,
            generated_by_agy: None,
        },
        dir_path: dir.to_string_lossy().into_owned(),
        html_content: String::new(),
        valid: false,
        error: None,
    };
    let checked = read_file(dir, "manifest.json")
        .map_err(|e| e.to_string())
        .and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
        .and_then(|v| validate(v).map_err(|errors| errors.join("；")));
    let mut manifest = match checked {
        Ok(manifest) if manifest.id == id => manifest,
        Ok(_) => {
            result.error = Some("manifest.id 与组件目录不一致".into());
            return result;
        }
        Err(error) => {
            result.error = Some(error);
            return result;
        }
    };
    let granted = read_file(dir, GRANTS)
        .ok()
        .and_then(|s| serde_json::from_str::<HashSet<String>>(&s).ok())
        .unwrap_or_default();
    manifest.permissions.retain(|p| granted.contains(p));
    match read_file(dir, &manifest.entry) {
        Ok(html) => {
            result.html_content = sandbox(&html, &manifest);
            result.valid = true;
        }
        Err(e) => result.error = Some(format!("入口文件不存在或不安全: {} ({e})", manifest.entry)),
    }
    result.manifest = manifest;
    result
}

pub struct WidgetService {
    pub widgets_dir: PathBuf,
}

impl WidgetService {
    pub fn new(widgets_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&widgets_dir);
        let sample = widgets_dir.join("pomodoro-mini");
        if directory(&widgets_dir) && directory(&sample) && !sample.join(GRANTS).exists() {
            use std::io::Write;
            if let Ok(mut file) = fs::File::create_new(sample.join(GRANTS)) {
                let _ = file.write_all(br#"["notify","radar.read"]"#);
            }
        }
        Self { widgets_dir }
    }

    pub fn list_widgets(&self) -> Vec<LoadedDiyWidget> {
        if !directory(&self.widgets_dir) {
            return vec![];
        }
        let Ok(entries) = fs::read_dir(&self.widgets_dir) else {
            return vec![];
        };
        let mut widgets = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(id) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if id.starts_with('.')
                || !directory(&path)
                || path.join("manifest.json").symlink_metadata().is_err()
            {
                continue;
            }
            widgets.push(load(&path, id));
        }
        widgets.sort_by(|a, b| a.manifest.id.cmp(&b.manifest.id));
        widgets
    }

    pub fn install_widget(&self, manifest_val: Value, html_content: String) -> Value {
        let manifest = match validate(manifest_val) {
            Ok(manifest) => manifest,
            Err(errors) => return json!({"ok": false, "errors": errors}),
        };
        match self.install(&manifest, &html_content) {
            Ok(widget) => json!({"ok": true, "widget": widget}),
            Err(e) => json!({"ok": false, "errors": [e.to_string()]}),
        }
    }

    fn install(&self, manifest: &DiyWidgetManifest, html: &str) -> io::Result<LoadedDiyWidget> {
        fs::create_dir_all(&self.widgets_dir)?;
        if !directory(&self.widgets_dir) {
            return Err(io::Error::other("组件目录不安全"));
        }
        let target = self.widgets_dir.join(&manifest.id);
        let replace = match target.symlink_metadata() {
            Ok(m) if m.is_dir() && !is_link(&m) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            _ => return Err(io::Error::other("组件目录不安全")),
        };
        // Build in a fresh directory so old entry paths cannot redirect writes.
        let staging = self
            .widgets_dir
            .join(format!(".install-{}", Uuid::new_v4()));
        let backup = self.widgets_dir.join(format!(".backup-{}", Uuid::new_v4()));
        fs::create_dir(&staging)?;
        let result = (|| {
            fs::write(
                staging.join("manifest.json"),
                serde_json::to_vec_pretty(manifest)?,
            )?;
            fs::write(
                staging.join(GRANTS),
                serde_json::to_vec_pretty(&manifest.permissions)?,
            )?;
            let entry = staging.join(&manifest.entry);
            fs::create_dir_all(entry.parent().unwrap())?;
            fs::write(entry, html)?;
            let mut widget = load(&staging, &manifest.id);
            if !widget.valid || widget.manifest.permissions != manifest.permissions {
                return Err(io::Error::other(
                    widget.error.unwrap_or_else(|| "安装后校验失败".into()),
                ));
            }
            if replace {
                fs::rename(&target, &backup)?;
            }
            if let Err(error) = fs::rename(&staging, &target) {
                if replace {
                    fs::rename(&backup, &target)?;
                }
                return Err(error);
            }
            if replace {
                let _ = fs::remove_dir_all(&backup);
            }
            widget.dir_path = target.to_string_lossy().into_owned();
            Ok(widget)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(staging);
        }
        result
    }

    pub fn remove_widget(&self, widget_id: &str) -> Value {
        if !valid_id(widget_id) || !directory(&self.widgets_dir) {
            return json!({"ok": false});
        }
        let target = self.widgets_dir.join(widget_id);
        let ok = match target.symlink_metadata() {
            Ok(m) if m.is_dir() && !is_link(&m) => fs::remove_dir_all(target).is_ok(),
            Err(e) => e.kind() == io::ErrorKind::NotFound,
            _ => false,
        };
        json!({"ok": ok})
    }

    pub fn build_agy_widget_gen_prompt(&self, requirement: &str) -> String {
        let prompt = r#"请为 SelfTool Personal Desktop Workbench 生成一个独立 DIY Widget。
严格只输出一个 JSON 代码块（不要任何额外解释），格式如下：
```json
{
  "manifest": {
    "id": "kebab-case-id",
    "name": "中文展示名",
    "description": "一句话说明",
    "version": "1.0.0",
    "apiVersion": 1,
    "entry": "index.html",
    "defaultSize": { "w": 4, "h": 4 },
    "permissions": ["notify"],
    "generatedByAgy": true
  },
  "html": "<!DOCTYPE html>...完整的自包含单文件 HTML+CSS+JS..."
}
```
要求：
1. permissions 只能从以下白名单挑选：clipboard.read, tasks.read, processes.read, radar.read, ssh.read, agy.ask, notify。
2. html 必须是完全自包含的暗色工业风 UI（背景 #121722，文字 #eef2f8，强调色 #f59e0b），不得引用任何外部 CDN 脚本或字体。
3. 可使用宿主注入的 window.SelfToolWidgetSDK（方法：notify({ title, body })、askAgy(prompt)、request("tasks.read" | "processes.read" | "radar.read" | "ssh.read" | "clipboard.read") 返回 Promise）。
用户需求："#;
        format!("{prompt}{requirement}")
    }
}

fn sandbox(html: &str, manifest: &DiyWidgetManifest) -> String {
    static DOCTYPE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^\s*<!doctype\s+html\s*>").unwrap());
    let config = json!({"widgetId": manifest.id, "permissions": manifest.permissions})
        .to_string()
        .replace('<', "\\u003c");
    let bootstrap = r#"<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<script>
(() => {
  'use strict';
  const { widgetId, permissions } = __CONFIG__;
  const pending = new Map();
  let seq = 0;
  for (const key of ['open', 'alert', 'confirm', 'prompt']) {
    Object.defineProperty(window, key, { value: () => null, configurable: false, writable: false });
  }
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || data?.type !== 'self-tool:widget-response' ||
        data.widgetId !== widgetId) return;
    const request = pending.get(data.requestId);
    if (!request) return;
    pending.delete(data.requestId);
    clearTimeout(request.timer);
    if (data.error) request.reject(new Error(String(data.error)));
    else request.resolve(data.result);
  });
  function request(action, payload) {
    return new Promise((resolve, reject) => {
      if (!permissions.includes(action) || action === 'clipboard.write') {
        reject(new Error('Permission denied'));
        return;
      }
      const requestId = widgetId + ':' + (++seq);
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('Widget request timed out'));
      }, 30000);
      pending.set(requestId, { resolve, reject, timer });
      try {
        window.parent.postMessage({ type: 'self-tool:widget-request', widgetId, requestId, action, payload }, '*');
      } catch (error) {
        clearTimeout(timer);
        pending.delete(requestId);
        reject(error);
      }
    });
  }
  Object.defineProperty(window, 'SelfToolWidgetSDK', { value: Object.freeze({
    request, notify: message => request('notify', message), askAgy: prompt => request('agy.ask', prompt)
  }) });
})();
</script>
"#;
    bootstrap.replace("__CONFIG__", &config) + &DOCTYPE.replace(html, "")
}
