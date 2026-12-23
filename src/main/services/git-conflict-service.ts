import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface GitWorkspaceInfo {
  isRepo: boolean;
  branch?: string;
  dirtyFiles: string[];
}

export class GitConflictService {
  public inspectWorkspace(cwd: string): Promise<GitWorkspaceInfo> {
    if (!cwd || !fs.existsSync(cwd)) {
      return Promise.resolve({ isRepo: false, dirtyFiles: [] });
    }
    return new Promise((resolve) => {
      execFile(
        'git',
        ['status', '--porcelain', '--branch'],
        { cwd, timeout: 4000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolve({ isRepo: false, dirtyFiles: [] });
            return;
          }
          const lines = stdout.split(/\r?\n/).filter(Boolean);
          let branch: string | undefined;
          const dirtyFiles: string[] = [];

          for (const line of lines) {
            if (line.startsWith('## ')) {
              const rawBranch = line.slice(3).trim();
              branch = rawBranch.split('...')[0].replace(/^No commits yet on /, '');
            } else if (line.length > 3) {
              dirtyFiles.push(line.slice(3).trim());
            }
          }
          resolve({ isRepo: true, branch, dirtyFiles: dirtyFiles.slice(0, 60) });
        }
      );
    });
  }

  public getGitDiffSummary(cwd: string): Promise<string> {
    if (!cwd || !fs.existsSync(cwd)) return Promise.resolve('目录不存在');
    return new Promise((resolve) => {
      execFile(
        'git',
        ['status', '-sb'],
        { cwd, timeout: 4000, windowsHide: true },
        (_err, statusOut) => {
          execFile(
            'git',
            ['diff', '--stat'],
            { cwd, timeout: 4000, windowsHide: true },
            (_err2, diffOut) => {
              resolve(`${statusOut.trim()}\n\n${diffOut.trim()}`.trim() || '工作区干净，无未提交变更。');
            }
          );
        }
      );
    });
  }

  public createWorktree(
    cwd: string,
    branchName: string
  ): Promise<{ ok: boolean; path?: string; error?: string }> {
    if (!cwd || !fs.existsSync(cwd)) {
      return Promise.resolve({ ok: false, error: '工作目录不存在' });
    }
    const safeBranch = branchName.replace(/[^a-zA-Z0-9/_-]/g, '-');
    if (!safeBranch) {
      return Promise.resolve({ ok: false, error: '分支名不合法' });
    }
    const parent = path.dirname(cwd);
    const repoName = path.basename(cwd);
    const targetDir = path.join(parent, `${repoName}-${safeBranch.replace(/\//g, '-')}`);

    return new Promise((resolve) => {
      execFile(
        'git',
        ['worktree', 'add', targetDir, '-b', safeBranch],
        { cwd, timeout: 10_000, windowsHide: true },
        (err, _stdout, stderr) => {
          if (err) {
            resolve({ ok: false, error: stderr.trim() || err.message });
          } else {
            resolve({ ok: true, path: targetDir });
          }
        }
      );
    });
  }
}
