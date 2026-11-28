/**
 * Sync-restore guard for in-place mutation. Originals are kept as raw
 * bytes (Buffer) and written back verbatim, so files survive byte-exact —
 * encoding, BOM and line endings included. Restores on normal completion,
 * SIGINT/SIGTERM/SIGHUP, uncaught exceptions / unhandled rejections (via
 * `uncaughtExceptionMonitor`, which observes without swallowing the crash),
 * and process `exit` as a last resort.
 */

import { readFileSync, writeFileSync } from 'node:fs';

type GuardSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
const SIGNALS: readonly (readonly [GuardSignal, number])[] = [
  ['SIGINT', 2],
  ['SIGTERM', 15],
  ['SIGHUP', 1],
];

export class WorktreeGuard {
  private readonly originals = new Map<string, Buffer>();
  private readonly dirty = new Set<string>();
  private readonly sigHandlers = new Map<GuardSignal, () => void>();
  private readonly onCrash = () => this.restoreAll();
  private readonly onExit = () => this.restoreAll();

  constructor(private readonly exit: (code: number) => void = (c) => process.exit(c)) {}

  arm(): void {
    for (const [sig, n] of SIGNALS) {
      const handler = () => {
        this.restoreAll();
        this.exit(128 + n);
      };
      this.sigHandlers.set(sig, handler);
      process.once(sig, handler);
    }
    process.on('uncaughtExceptionMonitor', this.onCrash);
    process.on('exit', this.onExit);
  }

  disarm(): void {
    for (const [sig, handler] of this.sigHandlers) process.removeListener(sig, handler);
    this.sigHandlers.clear();
    process.removeListener('uncaughtExceptionMonitor', this.onCrash);
    process.removeListener('exit', this.onExit);
    this.restoreAll();
  }

  /** Remember `original` (the exact on-disk bytes) and write `mutated`. */
  apply(absPath: string, mutated: string, original?: Buffer): void {
    if (!this.originals.has(absPath)) {
      this.originals.set(absPath, original ?? readFileSync(absPath));
    }
    this.dirty.add(absPath);
    writeFileSync(absPath, mutated, 'utf8');
  }

  restore(absPath: string): void {
    const orig = this.originals.get(absPath);
    if (orig !== undefined && this.dirty.has(absPath)) {
      writeFileSync(absPath, orig);
      this.dirty.delete(absPath);
    }
  }

  restoreAll(): void {
    for (const p of [...this.dirty]) this.restore(p);
  }

  get dirtyCount(): number {
    return this.dirty.size;
  }
}
