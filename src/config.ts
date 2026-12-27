import { z } from 'zod';

/** Бесплатные модели OpenRouter в порядке предпочтения (проверены 2026-12-27). */
const DEFAULT_MODELS = [
  'nvidia/nemotron-3.5-super-vl:free',
  'prime-intellect/intellect-4:free',
  'z-ai/glm-5.3:free',
  'google/gemma-4-31b-it:free',
];

const schema = z.object({
  BOT_TOKEN: z.string().regex(/^\d+:[\w-]+$/, 'не похож на токен от @BotFather'),
  DATABASE_URL: z.string().startsWith('postgres', 'нужна строка подключения PostgreSQL'),
  /** Без ключа бот работает, выключен только /parse. */
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  /** Через запятую; заменяет список по умолчанию. */
  OPENROUTER_MODELS: z
    .string()
    .optional()
    .transform((value) => value?.split(',').map((model) => model.trim()).filter(Boolean) ?? [])
    .transform((models) => (models.length > 0 ? models : DEFAULT_MODELS)),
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
