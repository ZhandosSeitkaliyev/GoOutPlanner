// VS Code на Windows открывает папку как `c:\`, а Node грузит часть модулей из `C:\`:
// vitest оказывается в двух экземплярах и падает с «failed to find the runner».
// Поэтому запускаем его из пути с приведённым регистром.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

const cwd = realpathSync.native('.');
const vitest = join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const { status } = spawnSync(process.execPath, [vitest, ...process.argv.slice(2)], {
  cwd,
  stdio: 'inherit',
});
process.exit(status ?? 1);
