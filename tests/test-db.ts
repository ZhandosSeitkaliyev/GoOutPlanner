/** Отдельная база: тесты не трогают данные, с которыми работает dev-бот. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://goout:goout_local@127.0.0.1:5462/goout_test';
