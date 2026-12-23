import { Notification } from 'electron';
import type { RadarNotificationIntent } from '../../shared/radar-engine';

export class NotificationService {
  private readonly recentKeys = new Map<string, number>();

  public notify(
    intent: RadarNotificationIntent,
    soundEnabled: boolean,
    onClick?: () => void
  ): boolean {
    const dedupeKey = `${intent.kind}:${intent.runId || intent.title}`;
    const now = Date.now();
    const last = this.recentKeys.get(dedupeKey);
    if (last && now - last < 3000) {
      return false;
    }
    this.recentKeys.set(dedupeKey, now);

    // Prune old dedupe keys
    for (const [k, t] of this.recentKeys.entries()) {
      if (now - t > 60_000) this.recentKeys.delete(k);
    }

    if (!Notification.isSupported()) return false;

    const notif = new Notification({
      title: intent.title,
      body: intent.body,
      silent: !soundEnabled,
      urgency: intent.urgency === 'critical' ? 'critical' : 'normal',
    });

    if (onClick) {
      notif.on('click', onClick);
    }
    notif.show();
    return true;
  }

  public notifySimple(title: string, body: string, soundEnabled = true): void {
    if (!Notification.isSupported()) return;
    new Notification({ title, body, silent: !soundEnabled }).show();
  }
}
