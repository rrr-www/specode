/**
 * Remove a directory tree, retrying while Windows still holds a handle on it.
 * `rmSync`'s own `maxRetries` never actually waits, so children that released
 * the tree a moment ago still surface EBUSY/EPERM/ENOTEMPTY; this loop waits
 * for real (~10s worst case) and only retries those codes on Windows.
 */
import { rmSync } from 'node:fs';

export async function rmDirRetry(path: string): Promise<void> {
  for (let attempt = 0; attempt <= 40; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY') || attempt === 40) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
