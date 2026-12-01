/**
 * Spec: readProcessStdin — the Stop hook payload reader.
 * - an interactive (TTY) stdin resolves to '' without listening.
 * - piped input is concatenated across chunks until 'end'.
 * - a silent stream resolves to the accumulated text after the timeout.
 * - input past the 1MB cap stops the read early.
 * - an 'error' event resolves with whatever arrived, never rejects.
 * - the stream is always destroyed (no leaked listener on a reused stdin).
 */

import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readProcessStdin } from '../../src/cli/commands/hook.js';

class FakeStream extends EventEmitter {
  isTTY = false;
  destroyed = false;
  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

const asStdin = (s: FakeStream): NodeJS.ReadStream => s as NodeJS.ReadStream;

afterEach(() => {
  vi.useRealTimers();
});

describe('readProcessStdin', () => {
  it('a TTY stdin resolves to an empty payload without waiting', async () => {
    const s = new FakeStream();
    s.isTTY = true;
    await expect(readProcessStdin(asStdin(s))).resolves.toBe('');
  });

  it('piped chunks are concatenated and resolved on end', async () => {
    const s = new FakeStream();
    const p = readProcessStdin(asStdin(s));
    s.emit('data', Buffer.from('{"hook_event_name":"Stop",'));
    s.emit('data', Buffer.from('"cwd":"/repo"}'));
    s.emit('end');
    await expect(p).resolves.toBe('{"hook_event_name":"Stop","cwd":"/repo"}');
    expect(s.destroyed).toBe(true);
  });

  it('a silent stream resolves after the 2s timeout with what arrived', async () => {
    vi.useFakeTimers();
    const s = new FakeStream();
    const p = readProcessStdin(asStdin(s));
    s.emit('data', Buffer.from('{"a":'));
    await vi.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toBe('{"a":');
  });

  it('input past the 1MB cap resolves early without waiting for more', async () => {
    const s = new FakeStream();
    const p = readProcessStdin(asStdin(s));
    s.emit('data', Buffer.alloc(1024 * 1024 + 1, 0x61));
    await expect(p).resolves.toBe('');
    expect(s.destroyed).toBe(true);
  });

  it('an error event resolves with the accumulated text, never rejects', async () => {
    const s = new FakeStream();
    const p = readProcessStdin(asStdin(s));
    s.emit('data', Buffer.from('{"partial":'));
    s.emit('error', new Error('boom'));
    await expect(p).resolves.toBe('{"partial":');
  });
});
