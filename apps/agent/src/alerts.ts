/**
 * Operator alerts, shown on the operator page (D-40). An alert has a stable key, so a condition
 * that persists across ticks updates one alert instead of adding many; clearing the key marks it
 * resolved. Stored in the market Durable Object's storage.
 */

export type AlertLevel = "info" | "warning" | "critical";

export interface Alert {
  readonly key: string;
  readonly level: AlertLevel;
  readonly message: string;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly count: number;
  readonly resolvedAt: string | null;
}

const PREFIX = "alert:";
/** Resolved alerts kept for the page; older ones are deleted. */
const KEEP_RESOLVED = 20;

export class AlertStore {
  constructor(private readonly storage: DurableObjectStorage) {}

  /** Raises or refreshes the alert `key`. */
  async raise(key: string, level: AlertLevel, message: string, now = new Date()): Promise<void> {
    const existing = await this.storage.get<Alert>(PREFIX + key);
    const at = now.toISOString();
    const active = existing !== undefined && existing.resolvedAt === null;
    await this.storage.put<Alert>(PREFIX + key, {
      key,
      level,
      message,
      firstSeenAt: active ? existing.firstSeenAt : at,
      lastSeenAt: at,
      count: active ? existing.count + 1 : 1,
      resolvedAt: null,
    });
  }

  /** Marks `key` resolved, if it is active. */
  async clear(key: string, now = new Date()): Promise<void> {
    const existing = await this.storage.get<Alert>(PREFIX + key);
    if (existing === undefined || existing.resolvedAt !== null) return;
    await this.storage.put<Alert>(PREFIX + key, { ...existing, resolvedAt: now.toISOString() });
  }

  /** Active alerts first (most severe, then most recent), then recently resolved ones. */
  async list(): Promise<Alert[]> {
    const all = [...(await this.storage.list<Alert>({ prefix: PREFIX })).values()];
    const rank: Record<AlertLevel, number> = { critical: 0, warning: 1, info: 2 };
    const active = all
      .filter((a) => a.resolvedAt === null)
      .sort((a, b) => rank[a.level] - rank[b.level] || b.lastSeenAt.localeCompare(a.lastSeenAt));
    const resolved = all
      .filter((a) => a.resolvedAt !== null)
      .sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""));
    const stale = resolved.slice(KEEP_RESOLVED).map((a) => PREFIX + a.key);
    if (stale.length > 0) await this.storage.delete(stale);
    return [...active, ...resolved.slice(0, KEEP_RESOLVED)];
  }
}
