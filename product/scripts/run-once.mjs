import path from 'node:path';
import { pathToFileURL } from 'node:url';

const target = process.argv[2];
if (!target) {
  process.stderr.write('RUN_ONCE_TARGET_REQUIRED\n', () => process.exit(1));
} else {
  try {
    await import(pathToFileURL(path.resolve(target)).href);
    process.exit(0);
  } catch (error) {
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`${detail}\n`, () => process.exit(1));
  }
}
