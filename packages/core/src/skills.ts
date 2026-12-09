import { jasApiHeaders, type PlatformClientContext } from "./client-context.js";

export interface SkillIndexEntry {
  name: string;
  description: string;
  triggers: string[];
}

export interface SkillsCatalogOptions extends PlatformClientContext {
  refreshIntervalMs: number;
}

/** Default cadence for refreshing the platform skills index. */
const DEFAULT_SKILLS_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Periodically fetches the platform skills index from
 * GET /api/v1/skills. Keeps the last-good value on refresh failure.
 * Initial load failure is non-fatal — starts with an empty index.
 */
export class SkillsCatalog {
  private entries: SkillIndexEntry[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly opts: SkillsCatalogOptions;

  constructor(opts: SkillsCatalogOptions) {
    this.opts = opts;
  }

  async start(): Promise<void> {
    await this.refresh();
    this.timer = setInterval(() => {
      this.refresh().catch(() => {
        // Errors already logged in refresh()
      });
    }, this.opts.refreshIntervalMs);
  }

  list(): SkillIndexEntry[] {
    return this.entries;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async refresh(): Promise<void> {
    try {
      const res = await fetch(`${this.opts.apiUrl}/api/v1/skills`, {
        headers: jasApiHeaders(this.opts),
      });
      if (!res.ok) {
        console.warn(`[skills] refresh failed: HTTP ${res.status}`);
        return;
      }
      const body = (await res.json()) as { skills: SkillIndexEntry[] };
      this.entries = body.skills ?? [];
    } catch (err) {
      console.warn(`[skills] refresh error:`, err);
    }
  }
}

/**
 * Build a {@link SkillsCatalog} with the standard adapter refresh cadence.
 * Centralizes the default {@link DEFAULT_SKILLS_REFRESH_INTERVAL_MS} so the
 * three service bootstraps share one source of truth; callers pass only the
 * connection params (and may still override the interval).
 */
export function createSkillsCatalog(
  opts: Omit<SkillsCatalogOptions, "refreshIntervalMs"> & {
    refreshIntervalMs?: number;
  }
): SkillsCatalog {
  const { refreshIntervalMs = DEFAULT_SKILLS_REFRESH_INTERVAL_MS, ...rest } =
    opts;
  return new SkillsCatalog({ ...rest, refreshIntervalMs });
}
