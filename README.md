# SelfTool — 个人极度 DIY Windows 桌面工作台

独立运行的 Windows 桌面工作辅助控制台（Electron + React + Vite + TypeScript），深度直连 **AGY CLI (`agy`)**，并与 **Codex / Antigravity** 实时协同。

## 核心模块

1. **AI 实时对话雷达（严格无历史留存）**
   - 仅显示 **正在运行 / 需要处理 / 刚刚完成（默认 5 分钟或点击已读即焚）** 的 Codex 与 AGY 对话。
   - 纯内存态（`RadarEngine`），绝不写数据库、不保存聊天正文、重启即清空。
   - 支持 **专注模式**（普通完成静默合并，等待授权/报错立即提醒）、**「全部跑完叫我」**、以及 **多 Agent 工作区冲突预警**（检测 Codex 与 AGY 并行改动同仓库/文件，支持一键查看 `git diff` 或创建独立 `git worktree`）。
   - 通过官方 `~/.codex/hooks.json`（不触碰原有 `config.toml` `notify`）与 `~/.gemini/config/hooks.json` 经由本机 Windows Named Pipe 实时上报；桌面工具未开启时 Hook 脚本在 150ms 内静默返回 `{}` 并以 0 退出，绝不阻塞代理。
2. **直连 AGY CLI（全局命令栏 `Alt+Space` + 面板内助手）**
   - 使用 `agy -p ... --output-format stream-json` + `--conversation <id>` 精准续接，自动脱敏常见 Token/密钥/密码。
   - 在便签、进程监控、SSH 输出、剪贴板任意处点击 ✨ 即可一键带上下文发给 AGY 分析。
3. **任务便签 + 甘特图（双视图同源联动）**
   - 便签快速记录/置顶/进度滑动 + 甘特图时间线排期微调；可绑定运行中进程或一键交给 AGY 拆解排期。
4. **设备运行中任务进程监控**
   - `ProcessProvider` 统一扩展架构：内置本机 Windows CIM 采集（`deviceId:pid:createTime` 防 PID 复用）、远端 SSH 主机进程采集，以及可配置的局域网设备节点 HTTP API 接入。
5. **一键 SSH 指令（DEV/TEST/PROD 分色防呆）**
   - 支持导入复用 `~/.ssh/config`（不存明文密码），支持 `wt.exe` 弹窗交互与后台取回输出双模式；高危命令与 `PROD` 非白名单操作强制二次确认。
6. **便携智能变量剪贴板**
   - 支持 `{{clipboard}}`、`{{project}}`、`{{git.branch}}`、`{{environment}}`、`{{date}}`、`{{time}}`、`{{ssh.host}}`、`{{task.title}}` 动态模板，一键复制或直发 AGY。
7. **项目上下文快照（不含聊天历史）**
   - 一键保存/切换项目目录、任务筛选、布局预设与常用启动命令。
8. **极度 DIY 体系（三层定制）**
   - **拖拽与 JSON 配置**：解锁画布自由拖拽/缩放，所有个性化配置位于 `userdata/`。
   - **本地自定义代码 Widget**：在 `userdata/widgets/<id>/` 放入 `manifest.json` + `index.html`，自动校验、严格 CSP 沙箱隔离并热重载。
   - **AGY Widget Studio**：用自然语言描述需求，直连 AGY CLI 生成新组件 → 隔离预览 → 权限确认 → 热加载上画布（失败自动回滚）。

## 一键启动（Windows）

- **无黑框静默一键启动**：双击根目录的 `Start-SelfTool.vbs`（已构建时零弹窗直接拉起桌面工作台；首次在新机器克隆后会自动安装依赖并构建）。
- **命令行启动器**：双击根目录的 `Start-SelfTool.bat`（自动检测依赖与构建产物并启动）。
- **生成桌面快捷方式**：双击 `Create-Desktop-Shortcut.bat`，即可在 Windows 桌面生成 `SelfTool Workbench` 一键快捷方式。

## 常用命令

```powershell
# 开发模式（Vite 热更新 + Electron 桌面端）
npm run dev

# 生产构建并直接启动桌面端
npm start

# 运行类型检查与全部单元/集成测试
npm run typecheck
npm test

# 打包 Windows 便携版 EXE（输出到 release/）
npm run dist:win
```

## 默认全局快捷键

| 快捷键 | 动作 |
|---|---|
| `Alt + Space` | 呼出 / 隐藏全局 AGY 命令栏 |
| `Ctrl + Shift + W` | 呼出 / 隐藏主工作台 |
| `Ctrl + Shift + H` | 显示 / 隐藏屏幕贴边迷你 HUD |
