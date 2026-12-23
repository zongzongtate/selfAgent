import { clipboard } from 'electron';
import { renderTemplate } from '../../shared/templates';
import type { TemplateContextVars } from '../../shared/types';
import { GitConflictService } from './git-conflict-service';

export class ClipboardService {
  constructor(private readonly gitService: GitConflictService) {}

  public readText(): string {
    return clipboard.readText();
  }

  public writeText(text: string): void {
    clipboard.writeText(text);
  }

  public async resolveTemplate(
    template: string,
    overrides: Partial<TemplateContextVars>
  ): Promise<{ rendered: string; vars: TemplateContextVars }> {
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(
      now.getMinutes()
    ).padStart(2, '0')}`;

    const cwd = overrides.cwd || process.cwd();
    const git = await this.gitService.inspectWorkspace(cwd);

    const vars: TemplateContextVars = {
      clipboard: overrides.clipboard ?? clipboard.readText(),
      project: overrides.project || 'self-tool',
      cwd,
      'git.branch': overrides['git.branch'] || git.branch || 'detached',
      environment: overrides.environment || 'DEV',
      date,
      time,
      'ssh.host': overrides['ssh.host'] || '',
      'task.title': overrides['task.title'] || '',
      selection: overrides.selection || '',
    };

    return {
      rendered: renderTemplate(template, vars),
      vars,
    };
  }
}
