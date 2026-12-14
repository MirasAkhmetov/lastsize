import { z } from 'zod';

const nodeEnv = z.enum(['development', 'test', 'production']).default('development');
const logLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info');

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// URL' });
const redisUrl = z.url({ protocol: /^rediss?$/, error: 'must be a redis:// or rediss:// URL' });
const httpUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' });

const port = z.coerce.number().int().min(1).max(65535);

/** Docker Compose passes unset variables as empty strings: treat those as not set. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const originList = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  )
  .pipe(z.array(httpUrl).min(1, 'must contain at least one origin'));

/** 32 random bytes, base64-encoded: `openssl rand -base64 32`. */
const encryptionKey = z.string().refine((value) => Buffer.from(value, 'base64').length === 32, {
  message: 'must be 32 bytes encoded as base64 (openssl rand -base64 32)',
});

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

export const apiEnvSchema = z
  .object({
    NODE_ENV: nodeEnv,
    LOG_LEVEL: logLevel,
    API_HOST: z.string().min(1).default('0.0.0.0'),
    API_PORT: port.default(4000),
    CORS_ORIGINS: originList,
    DATABASE_URL: postgresUrl,
    REDIS_URL: redisUrl,
    /** Namespace for all Redis keys of this deployment (tests use a random one). */
    REDIS_KEY_PREFIX: z
      .string()
      .regex(/^[a-z0-9:_-]{1,32}$/)
      .default('ls:'),
    /** Encrypts secrets stored in the database (TOTP seeds, marketplace API tokens). */
    SECRETS_ENCRYPTION_KEY: encryptionKey,
    /** S3-compatible object storage for product photos. */
    S3_ENDPOINT: httpUrl,
    S3_REGION: z.string().min(1).default('kz-almaty-1'),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(8),
    S3_BUCKET_PUBLIC: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/),
    S3_BUCKET_PRIVATE: z.string().regex(/^[a-z0-9][a-z0-9.-]{2,62}$/),
    /** Wildberries API hosts; overridden only to point tests at a local fake. */
    WB_CONTENT_API_URL: httpUrl.default('https://content-api.wildberries.ru'),
    WB_PRICES_API_URL: httpUrl.default('https://discounts-prices-api.wildberries.ru'),
    WB_MARKETPLACE_API_URL: httpUrl.default('https://marketplace-api.wildberries.ru'),
    /**
     * Lets imports fetch price lists and photos from private addresses (localhost, 10.x …).
     * Only for tests with local fake servers; refused in production.
     */
    IMPORT_ALLOW_PRIVATE_HOSTS: flag,
    /** Public address of the site, for links in Telegram messages (password reset, orders). */
    PUBLIC_SITE_URL: httpUrl.default('http://localhost:3000'),
    /**
     * Telegram bot for sellers (order alerts, password reset without SMS). Optional: without a
     * token these features are switched off. The token is a secret: never logged or returned.
     */
    TELEGRAM_BOT_TOKEN: optional(
      z
        .string()
        .regex(/^\d{5,15}:[A-Za-z0-9_-]{30,64}$/, 'must look like 123456:ABC… from @BotFather'),
    ),
    TELEGRAM_BOT_USERNAME: optional(z.string().regex(/^[A-Za-z0-9_]{5,32}$/)),
    /** Overridden only to point tests at a local fake. */
    TELEGRAM_API_URL: httpUrl.default('https://api.telegram.org'),
    /** Web Push (VAPID) keys: `npx web-push generate-vapid-keys`. Optional, both or none. */
    VAPID_PUBLIC_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{80,100}$/)),
    VAPID_PRIVATE_KEY: optional(z.string().regex(/^[A-Za-z0-9_-]{40,50}$/)),
    VAPID_SUBJECT: z
      .string()
      .regex(/^(mailto:|https:\/\/)/)
      .default('mailto:support@lastsize.kz'),

    /**
     * Who takes online card payments. "none": buyers pay the store directly, as before.
     * "mock": a test bank inside this app, for development and tests only (refused in
     * production). A real bank is added as another value with its own keys.
     */
    PAYMENTS_PROVIDER: z.enum(['none', 'mock']).default('none'),
  })
  .refine((env) => Boolean(env.VAPID_PUBLIC_KEY) === Boolean(env.VAPID_PRIVATE_KEY), {
    path: ['VAPID_PRIVATE_KEY'],
    message: 'set both VAPID keys or none',
  })
  .refine((env) => Boolean(env.TELEGRAM_BOT_TOKEN) === Boolean(env.TELEGRAM_BOT_USERNAME), {
    path: ['TELEGRAM_BOT_USERNAME'],
    message: 'set both the Telegram bot token and its username, or none',
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.IMPORT_ALLOW_PRIVATE_HOSTS), {
    path: ['IMPORT_ALLOW_PRIVATE_HOSTS'],
    message: 'must not be enabled in production',
  })
  .refine((env) => !(env.NODE_ENV === 'production' && env.PAYMENTS_PROVIDER === 'mock'), {
    path: ['PAYMENTS_PROVIDER'],
    message: 'the test bank must not be used in production',
  });
export type ApiEnv = z.infer<typeof apiEnvSchema>;

/** Server-side only: read inside Next.js server components and route handlers. */
export const webServerEnvSchema = z.object({
  NODE_ENV: nodeEnv,
  API_INTERNAL_URL: httpUrl,
  NEXT_PUBLIC_SITE_URL: httpUrl,
});
export type WebServerEnv = z.infer<typeof webServerEnvSchema>;

/** Admin panel, server side only. */
export const adminServerEnvSchema = z.object({
  NODE_ENV: nodeEnv,
  API_INTERNAL_URL: httpUrl,
});
export type AdminServerEnv = z.infer<typeof adminServerEnvSchema>;
