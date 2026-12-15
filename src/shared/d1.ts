/**
 * Shared D1 / SQLite types & runtime environment bindings.
 */

export interface D1ExecResult {
  count: number;
  duration: number;
}

export interface D1RunMeta {
  duration: number;
  changes: number;
  last_row_id: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1RunMeta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(): Promise<T[]>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  exec(query: string): Promise<D1ExecResult>;
}

export interface ServerRuntimeEnv {
  DB: D1DatabaseLike;
  APP_URL?: string;
  APP_ENV?: string;
  SESSION_SECRET?: string;
  CSRF_SECRET?: string;
  BOOTSTRAP_SETUP_TOKEN?: string;
  STORAGE_MODE?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  DEFAULT_LOCALE?: string;
  DEFAULT_TIMEZONE?: string;
}
