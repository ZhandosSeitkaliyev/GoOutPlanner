import { execSync } from 'node:child_process';
import { TEST_DATABASE_URL } from './test-db.js';

/** Создаёт тестовую базу, если её нет, и применяет настоящие миграции. */
export default function setup() {
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL, DIRECT_URL: TEST_DATABASE_URL },
    stdio: 'pipe',
  });
}
