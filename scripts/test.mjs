#!/usr/bin/env node
// `npm test`: `node --test` with TMPDIR pointed at one fresh folder that is removed afterwards
// (#131). The tests make their fixtures with `mkdtempSync(join(tmpdir(), …))` at some 235 call
// sites and mostly never delete them; one run left ~1,370 folders (42k entries) behind, enough to
// exhaust the inodes of a tmpfs /tmp. Scoping TMPDIR here cleans every one of them, on success,
// on failure and on Ctrl-C, without touching each test. Extra arguments go to `node --test`, except
// a plugin's own .tsx test: node cannot load it, so its plugin runs through `claude plugin test`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const dir = mkdtempSync(join(tmpdir(), 'ac-test-run-'));
// Ctrl-C reaches the test runner too; this process waits for it to stop, then cleans up.
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {});
const args = process.argv.slice(2);
const pluginOf = (a) => /^(?:\.\/)?(mods\/[^/]+)\/.*\.test\.tsx$/.exec(a)?.[1];
const plugins = [...new Set(args.map(pluginOf).filter(Boolean))];
const nodeArgs = args.filter((a) => !pluginOf(a));
let status = 1;
try {
  // Only plugin tests asked for: a bare `node --test` would run the whole suite instead.
  const r = plugins.length && !nodeArgs.length ? { status: 0 } : spawnSync(process.execPath, ['--test', ...nodeArgs], {
    stdio: 'inherit',
    // Phase 59: the machine lock and run folders live under ASTRO_HEAVY_DIR; pinned inside the scratch
    // dir so `npm test` never touches (or waits on) the owner's real heavy-job lock.
    env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, ASTRO_HEAVY_DIR: join(dir, 'heavy') },
  });
  status = r.status ?? 1;
  for (const plugin of plugins) {
    const p = spawnSync('claude', ['plugin', 'test', plugin], {
      stdio: 'inherit',
      env: { ...process.env, HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'cfg') },
    });
    if (p.error) console.error(`cannot run claude plugin test ${plugin}: ${p.error.message}`);
    status ||= p.status ?? 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(status);
