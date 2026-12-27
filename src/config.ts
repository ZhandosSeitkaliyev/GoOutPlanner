import { z } from 'zod';

const schema = z.object({
  BOT_TOKEN: z.string().regex(/^\d+:[\w-]+$/, 'не похож на токен от @BotFather'),
  DATABASE_URL: z.string().startsWith('postgres', 'нужна строка подключения PostgreSQL'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Только имена переменных и причина: значения секретов в лог не попадают.
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Проверь переменные окружения:\n- ${problems.join('\n- ')}`);
  }
  return parsed.data;
}
