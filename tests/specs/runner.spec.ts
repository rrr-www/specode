import { afterAll, describe, expect, it } from 'vitest';
import { accessSync, constants as fsConstants, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runCommand } from '../../src/adapters/runner.js';

const dir = mkdtempSync(join(tmpdir(), 'specode-runner-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const node = (code: string) => ['node', '-e', code];
/** Process-group kill (grandchildren, stragglers) is POSIX-only: Windows only ends the direct child. */
const POSIX = process.platform !== 'win32';
/** True when `name` is an executable on PATH (looked up without a shell). */
function onPath(name: string): boolean {
  return (process.env['PATH'] ?? '').split(delimiter).some((d) => {
    try {
      accessSync(join(d, name), fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}
/** `setsid` is util-linux: absent on macOS and the BSDs. */
const SETSID = POSIX && onPath('setsid');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('runCommand: termination is classified, never inferred', () => {
  it('normal exit keeps the exit code', async () => {
    const r = await runCommand(node('process.stdout.write("hi"); process.exit(3)'), { cwd: dir, timeoutMs: 10_000 });
    expect(r).toMatchObject({ termination: 'exit', exitCode: 3, timedOut: false, signal: null, stdout: 'hi' });
  });

  it('spawn failure (ENOENT) is spawn_error with a null exit code', async () => {
    const r = await runCommand(['definitely-not-a-binary-xyz'], { cwd: dir, timeoutMs: 10_000 });
    expect(r.termination).toBe('spawn_error');
    expect(r.spawnError).toBe('ENOENT');
    expect(r.exitCode).toBeNull();
    expect(r.timedOut).toBe(false);
  });

  it('empty argv is a spawn_error', async () => {
    const r = await runCommand([], { cwd: dir, timeoutMs: 1000 });
    expect(r.termination).toBe('spawn_error');
  });

  it('an external SIGKILL (e.g. OOM killer) is a signal on POSIX, never a timeout', async () => {
    const r = await runCommand(node('process.kill(process.pid, "SIGKILL")'), { cwd: dir, timeoutMs: 10_000 });
    if (POSIX) {
      expect(r.termination).toBe('signal');
      expect(r.signal).toBe('SIGKILL');
      expect(r.exitCode).toBeNull();
    } else {
      expect(r.termination).toBe('exit'); // Windows termination carries no POSIX signal
    }
    expect(r.timedOut).toBe(false);
  });

  it('output beyond maxBufferBytes is max_buffer, not a test failure', async () => {
    const r = await runCommand(node('process.stdout.write("x".repeat(4096)); setTimeout(() => {}, 5000)'), {
      cwd: dir,
      timeoutMs: 10_000,
      maxBufferBytes: 1024,
    });
    expect(r.termination).toBe('max_buffer');
    expect(r.exitCode).toBeNull();
  });

  it('our timer marks timeout and force-kills the direct child on every platform', async () => {
    const r = await runCommand(node('setTimeout(() => {}, 60_000)'), { cwd: dir, timeoutMs: 300 });
    expect(r).toMatchObject({ termination: 'timeout', timedOut: true, exitCode: null });
  });

  it('our timer marks timeout and kills the whole process group (grandchildren too)', async () => {
    if (!POSIX) return; // no process groups on Windows
    const marker = join(dir, 'grandchild-survived');
    const grandchild = `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(marker)}, "x"), 1200)`;
    const parent = `require("child_process").spawn("node", ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }); setTimeout(() => {}, 60000)`;
    const r = await runCommand(node(parent), { cwd: dir, timeoutMs: 300 });
    expect(r.termination).toBe('timeout');
    expect(r.timedOut).toBe(true);
    await wait(1800);
    expect(existsSync(marker)).toBe(false);
  });

  it('stragglers left behind when the direct child exits are reaped', async () => {
    if (!POSIX) return; // no process groups on Windows
    const marker = join(dir, 'straggler-survived');
    const grandchild = `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(marker)}, "x"), 1200)`;
    const parent = `require("child_process").spawn("node", ["-e", ${JSON.stringify(grandchild)}], { stdio: "ignore" }).unref()`;
    const r = await runCommand(node(parent), { cwd: dir, timeoutMs: 10_000 });
    expect(r.termination).toBe('exit');
    expect(r.exitCode).toBe(0);
    await wait(1800);
    expect(existsSync(marker)).toBe(false);
  });

  it('passes extra env through', async () => {
    const r = await runCommand(node('process.exit(process.env.CS_X === "1" ? 0 : 1)'), {
      cwd: dir,
      timeoutMs: 10_000,
      env: { CS_X: '1' },
    });
    expect(r.exitCode).toBe(0);
  });
});

const sh = (script: string) => ['sh', '-c', script];

describe('runCommand: a process that escaped the group cannot keep the run open', () => {
  it('timeout resolves promptly even when another session holds the pipes', async () => {
    if (!SETSID) return; // needs sh and setsid (util-linux)
    const t0 = Date.now();
    const r = await runCommand(sh('setsid sleep 4 & wait'), { cwd: dir, timeoutMs: 500 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r).toMatchObject({ termination: 'timeout', timedOut: true, exitCode: null });
  });

  it('a normal exit keeps its exit code and output when a detached straggler holds the pipes', async () => {
    if (!SETSID) return; // needs sh and setsid (util-linux)
    const t0 = Date.now();
    const r = await runCommand(sh('setsid sleep 4 & echo done; exit 3'), { cwd: dir, timeoutMs: 10_000 });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r).toMatchObject({ termination: 'exit', exitCode: 3, timedOut: false, stdout: 'done\n' });
  });

  it('output overflow resolves promptly even when another session holds the pipes', async () => {
    if (!SETSID) return; // needs sh and setsid (util-linux)
    const t0 = Date.now();
    const r = await runCommand(sh('setsid sleep 4 & head -c 8192 /dev/zero; wait'), {
      cwd: dir,
      timeoutMs: 10_000,
      maxBufferBytes: 1024,
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(r.termination).toBe('max_buffer');
  });
});
