export const DEFAULT_LOCAL_DB_PATH = './.data/dentverse.sqlite';
export const DEFAULT_LOCAL_STORAGE_MODE = 'unconfigured';
export const DEFAULT_LOCAL_APP_ENV = 'development';

const ALLOWED_APP_ENVS = new Set(['development', 'test', 'staging', 'preview', 'production']);

/**
 * Resolves the local SQLite database path for dev/migration CLI tools.
 * Rejects accidental numeric placeholders (e.g. "2255") or malformed values
 * and falls back safely to ./.data/dentverse.sqlite.
 */
export function resolveLocalDbPath(rawValue?: string): string {
  const trimmed = rawValue?.trim() ?? '';
  if (!trimmed) {
    return DEFAULT_LOCAL_DB_PATH;
  }

  if (trimmed === ':memory:') {
    return trimmed;
  }

  // Reject pure numeric strings (e.g. "2255") or anything without a path separator / sqlite extension
  const looksLikeNumericPlaceholder = /^\d+$/.test(trimmed);
  const hasControlOrWhitespace = /[\r\n\t]/.test(trimmed);
  const looksLikeSqlitePath =
    /[\\/]/.test(trimmed) || /\.(sqlite|sqlite3|db)$/i.test(trimmed);

  if (looksLikeNumericPlaceholder || hasControlOrWhitespace || !looksLikeSqlitePath) {
    console.warn(
      `[DENTVERSE local-env] Ignoring invalid LOCAL_DB_PATH override; using ${DEFAULT_LOCAL_DB_PATH}`,
    );
    return DEFAULT_LOCAL_DB_PATH;
  }

  return trimmed;
}

/**
 * R2/external storage is permanently excluded; only "unconfigured" is valid in local dev.
 */
export function resolveLocalStorageMode(rawValue?: string): 'unconfigured' {
  const trimmed = rawValue?.trim().toLowerCase() ?? '';
  if (!trimmed || trimmed === DEFAULT_LOCAL_STORAGE_MODE) {
    return DEFAULT_LOCAL_STORAGE_MODE;
  }

  console.warn(
    `[DENTVERSE local-env] Ignoring unsupported STORAGE_MODE override; using ${DEFAULT_LOCAL_STORAGE_MODE}`,
  );
  return DEFAULT_LOCAL_STORAGE_MODE;
}

/**
 * Normalizes APP_ENV for local Express dev server without allowing stray placeholders like "2255".
 */
export function resolveLocalAppEnv(rawAppEnv?: string, rawNodeEnv?: string): string {
  const candidate = rawAppEnv?.trim().toLowerCase() ?? '';
  if (ALLOWED_APP_ENVS.has(candidate)) {
    return candidate;
  }

  if (candidate) {
    console.warn(
      `[DENTVERSE local-env] Ignoring invalid APP_ENV override; falling back safely`,
    );
  }

  const nodeEnv = rawNodeEnv?.trim().toLowerCase() ?? '';
  return nodeEnv === 'production' ? 'production' : DEFAULT_LOCAL_APP_ENV;
}
