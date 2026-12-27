import { randomUUID } from "node:crypto";
import { z } from "zod";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface EnvConfig {
  readOnly?: boolean;
  /** Optional per-call ceiling for hosts with a subrequest budget. */
  syncPageLimit?: number;
  /** Prevent forwarding Web credentials on hosts without an egress gateway. */
  rejectRedirects?: boolean;
  authorization?: string;
  cookie?: string;
  userAgent: string;
  baseUrl: string;
  webBaseUrl?: string;
  timezone: string;
  logLevel: LogLevel;
  readEndpoint?: string;
  syncEndpoint?: string;
  writeEndpoint?: string;
  deviceId?: string;
  deviceModel?: string;
  webPlatform?: string;
  requestTimeoutMs?: number;
}

const LogLevelSchema = z.enum(["debug", "info", "warn", "error"]);

const EnvSchema = z.object({
  FLOMO_READ_ONLY: z.enum(["true", "false"]).optional(),
  FLOMO_AUTHORIZATION: z.string().optional(),
  FLOMO_COOKIE: z.string().optional(),
  FLOMO_USER_AGENT: z.string().optional(),
  FLOMO_BASE_URL: z.string().url().optional(),
  FLOMO_WEB_BASE_URL: z.string().url().optional(),
  FLOMO_TIMEZONE: z.string().optional(),
  LOG_LEVEL: z.string().optional(),
  FLOMO_READ_ENDPOINT: z.string().optional(),
  FLOMO_SYNC_ENDPOINT: z.string().optional(),
  FLOMO_WRITE_ENDPOINT: z.string().optional(),
  FLOMO_DEVICE_ID: z.string().optional(),
  FLOMO_DEVICE_MODEL: z.string().optional(),
  FLOMO_WEB_PLATFORM: z.string().optional(),
  FLOMO_REQUEST_TIMEOUT_MS: z.string().optional(),
});

let defaultDeviceId: string | undefined;

/**
 * Reads the configuration from environment variables. It does not load a `.env` file: the stdio
 * command does that before calling it, and a library host decides for itself.
 */
export function loadEnv(env: Record<string, string | undefined> = process.env): EnvConfig {
  const parsed = EnvSchema.parse(env);
  const logLevel = LogLevelSchema.safeParse(parsed.LOG_LEVEL);
  const timezone = parsed.FLOMO_TIMEZONE?.trim() || "Asia/Shanghai";
  validateTimezone(timezone);

  return {
    readOnly: parsed.FLOMO_READ_ONLY === undefined ? undefined : parsed.FLOMO_READ_ONLY === "true",
    authorization: emptyToUndefined(parsed.FLOMO_AUTHORIZATION),
    cookie: emptyToUndefined(parsed.FLOMO_COOKIE),
    userAgent: parsed.FLOMO_USER_AGENT?.trim() || "Mozilla/5.0",
    baseUrl: trimTrailingSlash(parsed.FLOMO_BASE_URL?.trim() || "https://flomoapp.com"),
    webBaseUrl: trimTrailingSlash(parsed.FLOMO_WEB_BASE_URL?.trim() || "https://v.flomoapp.com"),
    timezone,
    logLevel: logLevel.success ? logLevel.data : "info",
    readEndpoint: emptyToUndefined(parsed.FLOMO_READ_ENDPOINT),
    syncEndpoint: emptyToUndefined(parsed.FLOMO_SYNC_ENDPOINT),
    writeEndpoint: emptyToUndefined(parsed.FLOMO_WRITE_ENDPOINT),
    deviceId: emptyToUndefined(parsed.FLOMO_DEVICE_ID) ?? (defaultDeviceId ??= randomUUID()),
    deviceModel: emptyToUndefined(parsed.FLOMO_DEVICE_MODEL) ?? "Other",
    webPlatform: emptyToUndefined(parsed.FLOMO_WEB_PLATFORM) ?? "Web",
    requestTimeoutMs: parsePositiveInteger(parsed.FLOMO_REQUEST_TIMEOUT_MS, 30_000, "FLOMO_REQUEST_TIMEOUT_MS"),
  };
}

function emptyToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function validateTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
  } catch (error) {
    throw new Error(`FLOMO_TIMEZONE 不是有效的 IANA timezone：${timezone}`, { cause: error });
  }
}

function parsePositiveInteger(value: string | undefined, fallback: number, name: string): number {
  const trimmed = value?.trim();
  if (!trimmed) {
    return fallback;
  }

  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} 必须是正整数毫秒数。`);
  }

  return parsed;
}
