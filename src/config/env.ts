import { z } from 'zod';

export interface DemoAuthConfig {
  username: string;
  password: string;
  allowedOrigins: ReadonlySet<string>;
}

const envPort = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)
  .pipe(
    z
      .string()
      .regex(/^[0-9]+$/)
      .transform(Number)
      .pipe(z.int().min(0).max(65_535))
      .optional(),
  );

const originSchema = z
  .url({ protocol: /^https?$/ })
  .transform((value) => new URL(value))
  .refine(
    ({ username, password, pathname, search, hash }) =>
      !username && !password && pathname === '/' && !search && !hash,
  )
  .transform((url) => url.origin);

const apiEnvSchema = z.object({
  HOST: z
    .string()
    .optional()
    .transform((value) => value?.trim() || '127.0.0.1'),
  PORT: envPort,
  API_PORT: envPort,
  DEMO_AUTH_USERNAME: z
    .string()
    .refine(
      (value) =>
        !!value.trim() && !value.includes(':') && !/\p{Cc}/u.test(value),
    ),
  DEMO_AUTH_PASSWORD: z
    .string()
    .refine((value) => !!value.trim() && !/\p{Cc}/u.test(value)),
  DEMO_ALLOWED_ORIGINS: z
    .string()
    .optional()
    .transform((value) =>
      (value ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    )
    .pipe(z.array(originSchema)),
});

export function readApiConfig(env: NodeJS.ProcessEnv): {
  host: string;
  port: number;
  demoAuth: DemoAuthConfig;
} {
  const parsed = apiEnvSchema.safeParse(env);
  if (!parsed.success) {
    const keys = new Set(parsed.error.issues.map((issue) => issue.path[0]));
    throw new Error(
      `Invalid API environment settings. Check these values: ${[...keys].join(', ')}.`,
    );
  }

  const {
    HOST: host,
    PORT: port = 3000,
    API_PORT: publicPort = port,
    DEMO_AUTH_USERNAME: username,
    DEMO_AUTH_PASSWORD: password,
    DEMO_ALLOWED_ORIGINS: origins,
  } = parsed.data;

  const allowedOrigins = new Set(origins);
  const localPorts = publicPort === 0 ? [5173] : [publicPort, 5173];
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    for (const port of localPorts) {
      allowedOrigins.add(new URL(`http://${host}:${port}`).origin);
    }
  }

  return { host, port, demoAuth: { username, password, allowedOrigins } };
}
