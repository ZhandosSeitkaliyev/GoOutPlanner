import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Уже заданные переменные окружения loadEnvFile не перезаписывает.
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // Миграциям нужно прямое подключение (5432), pooler Supabase (6543) для них не годится.
    // Пустая строка допустима для `prisma generate` — там база не нужна.
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '',
  },
});
