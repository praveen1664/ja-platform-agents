export interface SecretStoreOptions {
  fetchFn: () => Promise<string>;
  pollIntervalMs: number;
}

/** Env var holding the JAS service API key every adapter authenticates with. */
const SERVICE_API_KEY_ENV = "JAS_SERVICE_API_KEY";
/** Default secret refresh cadence shared by all adapters. */
const DEFAULT_SECRET_POLL_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Build the standard service-key {@link SecretStore} used by every adapter
 * entrypoint: it reads {@link SERVICE_API_KEY_ENV} on each (re)fetch and throws
 * if the key is absent. Centralizes the env var name, error message, and poll
 * cadence so the three service bootstraps share one source of truth.
 */
export function createServiceKeySecretStore(
  options: { pollIntervalMs?: number } = {}
): SecretStore {
  return new SecretStore({
    fetchFn: async () => {
      const key = process.env[SERVICE_API_KEY_ENV];
      if (!key) throw new Error(`${SERVICE_API_KEY_ENV} not set`);
      return key;
    },
    pollIntervalMs: options.pollIntervalMs ?? DEFAULT_SECRET_POLL_INTERVAL_MS,
  });
}

export class SecretStore {
  private value: string | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private fetchFn: () => Promise<string>;
  private pollIntervalMs: number;

  constructor(options: SecretStoreOptions) {
    this.fetchFn = options.fetchFn;
    this.pollIntervalMs = options.pollIntervalMs;
  }

  async start(): Promise<void> {
    this.value = await this.fetchFn();
    this.timer = setInterval(async () => {
      try {
        this.value = await this.fetchFn();
      } catch {
        // Keep old value on failure — will retry next interval
      }
    }, this.pollIntervalMs);
  }

  get(): string {
    if (this.value === undefined) {
      throw new Error("SecretStore not started");
    }
    return this.value;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
