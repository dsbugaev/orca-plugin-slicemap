// Orca replacement for bb-plugin-slicemap's lib/private-store.ts (v0.3.3, commit 8c14000).
// The PrivateStore contract that lib/oauth.ts uses is the same; the credentials live in the
// plugin's encrypted secrets (secrets:own, kept with the OS keychain) instead of a file.

export interface PrivateStore {
  read(): Promise<unknown>;
  write(value: unknown): Promise<void>;
  exclusive?<T>(job: () => Promise<T>): Promise<T>;
}

/** The part of Orca's SecretsApi this store needs. */
export interface SecretsLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The saved sign-in exists but cannot be read; resetting it is the only way forward. */
export class UnreadableCredentials extends Error {
  readonly code = "invalid_credentials";
}

export function isUnreadableCredentials(cause: unknown): boolean {
  return cause instanceof UnreadableCredentials || (cause instanceof Error && (cause as { code?: unknown }).code === "invalid_credentials");
}

const MAX_BYTES = 64 * 1024;

// A worker restart can briefly overlap the old worker's last calls inside one process during
// tests; share only lock promises, never tokens.
const lockSymbol = Symbol.for("orca-plugin-slicemap.credential-locks");
const shared = globalThis as typeof globalThis & { [lockSymbol]?: Map<string, Promise<void>> };
const locks = (shared[lockSymbol] ??= new Map<string, Promise<void>>());

export function secretStore(secrets: SecretsLike, key = "oauth"): PrivateStore {
  return {
    exclusive<T>(job: () => Promise<T>): Promise<T> {
      const result = (locks.get(key) ?? Promise.resolve()).then(job);
      const settled = result.then(() => {}, () => {});
      locks.set(key, settled);
      void settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
      return result;
    },
    async read() {
      const raw = await secrets.get(key);
      if (raw === null || raw === undefined || raw === "") return undefined;
      if (raw.length > MAX_BYTES) throw new UnreadableCredentials("Invalid Slicemap credentials.");
      try {
        return JSON.parse(raw);
      } catch {
        throw new UnreadableCredentials("Slicemap credentials could not be read.");
      }
    },
    async write(value) {
      const text = JSON.stringify(value);
      if (text.length > MAX_BYTES) throw new Error("Slicemap credentials are too large to keep.");
      await secrets.set(key, text);
    },
  };
}

/** An in-memory SecretsLike for tests and for `orca plugin check`'s stand-in host. */
export function memorySecrets(initial: Record<string, string> = {}): SecretsLike & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    async get(key) { return key in data ? data[key]! : null; },
    async set(key, value) { data[key] = value; },
    async delete(key) { delete data[key]; },
  };
}
