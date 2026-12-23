import net from 'node:net';
import os from 'node:os';
import type { ClientSurface, IncomingRadarEvent } from '../../shared/types';

const MAX_BUFFER_BYTES = 65_536;
const MAX_CONCURRENT_SOCKETS = 32;
const SOCKET_IDLE_TIMEOUT_MS = 5000;

const ALLOWED_SURFACES = new Set<ClientSurface>(['desktop', 'cli', 'ide', 'managed']);

const ALLOWED_EVENT_TYPES = new Set<IncomingRadarEvent['eventType']>([
  'session_start',
  'turn_start',
  'tool_start',
  'tool_end',
  'permission_request',
  'turn_complete',
  'turn_error',
  'turn_cancel',
  'heartbeat',
]);

function sanitizeReason(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 40);
  return cleaned || undefined;
}

export function getDefaultRadarPipeName(): string {
  const user = (os.userInfo().username || 'user').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `\\\\.\\pipe\\self-tool-radar-${user}`;
}

export class RadarPipeCollector {
  private server: net.Server | null = null;
  private listening = false;
  private activeSockets = 0;
  private eventsReceived = 0;
  private lastEventAt?: number;

  constructor(
    public readonly pipeName: string = getDefaultRadarPipeName(),
    private readonly onEvent: (event: IncomingRadarEvent) => void
  ) {}

  public start(): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.server && this.listening) {
        resolve(true);
        return;
      }

      const server = net.createServer((socket) => {
        if (this.activeSockets >= MAX_CONCURRENT_SOCKETS) {
          socket.destroy();
          return;
        }
        this.activeSockets += 1;
        socket.setTimeout(SOCKET_IDLE_TIMEOUT_MS, () => socket.destroy());
        socket.once('close', () => {
          this.activeSockets = Math.max(0, this.activeSockets - 1);
        });

        let buf = '';
        socket.setEncoding('utf8');
        socket.on('data', (chunk) => {
          if (buf.length + chunk.length > MAX_BUFFER_BYTES) {
            socket.destroy();
            return;
          }
          buf += chunk;
          let idx: number;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (line) this.handleLine(line);
          }
        });
        socket.on('end', () => {
          const tail = buf.trim();
          if (tail && tail.length <= MAX_BUFFER_BYTES) this.handleLine(tail);
        });
        socket.on('error', () => {
          // ignore client disconnects
        });
      });

      server.on('error', () => {
        this.listening = false;
        resolve(false);
      });

      server.listen(this.pipeName, () => {
        this.server = server;
        this.listening = true;
        resolve(true);
      });
    });
  }

  private handleLine(line: string): void {
    try {
      const parsed = JSON.parse(line) as Partial<IncomingRadarEvent>;
      if (!parsed || (parsed.agent !== 'codex' && parsed.agent !== 'agy')) return;
      if (
        typeof parsed.conversationId !== 'string' ||
        !parsed.conversationId.trim() ||
        parsed.conversationId.length > 160
      ) {
        return;
      }
      if (!parsed.eventType || !ALLOWED_EVENT_TYPES.has(parsed.eventType)) return;

      const now = Date.now();
      const ts =
        typeof parsed.timestamp === 'number' &&
        Number.isFinite(parsed.timestamp) &&
        Math.abs(parsed.timestamp - now) < 86_400_000
          ? parsed.timestamp
          : now;

      this.eventsReceived += 1;
      this.lastEventAt = now;

      // External pipe events are always tagged source: 'hook' with validated bounds
      const surface =
        typeof parsed.clientSurface === 'string' &&
        ALLOWED_SURFACES.has(parsed.clientSurface as ClientSurface)
          ? (parsed.clientSurface as ClientSurface)
          : undefined;
      const contextRemaining =
        typeof parsed.contextRemainingPercent === 'number' &&
        Number.isFinite(parsed.contextRemainingPercent)
          ? Math.max(0, Math.min(100, Math.round(parsed.contextRemainingPercent)))
          : undefined;

      this.onEvent({
        agent: parsed.agent,
        source: 'hook',
        clientSurface: surface,
        model:
          typeof parsed.model === 'string' && parsed.model.trim()
            ? parsed.model.trim().slice(0, 80)
            : undefined,
        modelLabel:
          typeof parsed.modelLabel === 'string' && parsed.modelLabel.trim()
            ? parsed.modelLabel.trim().slice(0, 80)
            : undefined,
        reasoningEffort:
          typeof parsed.reasoningEffort === 'string' && parsed.reasoningEffort.trim()
            ? parsed.reasoningEffort.trim().toLowerCase().slice(0, 32)
            : undefined,
        contextRemainingPercent: contextRemaining,
        eventType: parsed.eventType,
        conversationId: parsed.conversationId.trim(),
        turnId:
          typeof parsed.turnId === 'string' && parsed.turnId.trim()
            ? parsed.turnId.trim().slice(0, 64)
            : undefined,
        title:
          typeof parsed.title === 'string' && parsed.title.trim()
            ? parsed.title.trim().slice(0, 120)
            : undefined,
        cwd:
          typeof parsed.cwd === 'string' && parsed.cwd.trim()
            ? parsed.cwd.trim().slice(0, 300)
            : undefined,
        toolName:
          typeof parsed.toolName === 'string' && parsed.toolName.trim()
            ? parsed.toolName.trim().slice(0, 80)
            : undefined,
        filePath:
          typeof parsed.filePath === 'string' && parsed.filePath.trim()
            ? parsed.filePath.trim().slice(0, 400)
            : undefined,
        terminationReason: sanitizeReason(parsed.terminationReason),
        fullyIdle: typeof parsed.fullyIdle === 'boolean' ? parsed.fullyIdle : undefined,
        confidence: 'high',
        timestamp: ts,
      });
    } catch {
      // Ignore malformed lines
    }
  }

  public getStats(): { listening: boolean; eventsReceived: number; lastEventAt?: number } {
    return {
      listening: this.listening,
      eventsReceived: this.eventsReceived,
      lastEventAt: this.lastEventAt,
    };
  }

  public stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) {
        this.listening = false;
        resolve();
        return;
      }
      this.server.close(() => {
        this.server = null;
        this.listening = false;
        resolve();
      });
    });
  }
}
