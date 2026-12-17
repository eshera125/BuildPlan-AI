#!/usr/bin/env node
/**
 * Cross-platform pre-flight check for BuildPlan AI CI & local builds.
 *
 * 1. Verifies package-lock.json contains BOTH Linux x64 and Windows x64
 *    optional native platform packages (preventing npm/cli#4828 regressions).
 * 2. Verifies the current OS/arch native binaries (Rollup, esbuild,
 *    Tailwind CSS Oxide, Lightning CSS) are actually installed in node_modules.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

const require = createRequire(import.meta.url);
const rootDir = process.cwd();
const lockPath = path.join(rootDir, 'package-lock.json');

if (!fs.existsSync(lockPath)) {
  console.error('ERROR: package-lock.json is missing. Reproducible npm ci requires a committed lockfile.');
  process.exit(1);
}

const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const lockPkgs = new Set(Object.keys(lock.packages ?? {}));

const requiredCrossPlatformLockEntries = [
  'node_modules/@rollup/rollup-win32-x64-msvc',
  'node_modules/@rollup/rollup-linux-x64-gnu',
  'node_modules/@esbuild/win32-x64',
  'node_modules/@esbuild/linux-x64',
  'node_modules/@tailwindcss/oxide-win32-x64-msvc',
  'node_modules/@tailwindcss/oxide-linux-x64-gnu',
  'node_modules/lightningcss-win32-x64-msvc',
  'node_modules/lightningcss-linux-x64-gnu',
];

const missingLockEntries = requiredCrossPlatformLockEntries.filter((entry) => !lockPkgs.has(entry));
if (missingLockEntries.length > 0) {
  console.error(
    'ERROR: package-lock.json is missing required cross-platform optionalDependencies (npm/cli#4828):',
  );
  for (const entry of missingLockEntries) {
    console.error(`  - ${entry}`);
  }
  console.error(
    'Regenerate package-lock.json in a clean directory without node_modules using: npm install --package-lock-only',
  );
  process.exit(1);
}
console.log(
  `Lockfile OK: verified all ${requiredCrossPlatformLockEntries.length} Linux x64 + Windows x64 native entries.`,
);

const platformChecks = {
  'win32-x64': [
    { name: '@rollup/rollup-win32-x64-msvc', binary: 'rollup.win32-x64-msvc.node' },
    { name: '@esbuild/win32-x64', binary: 'esbuild.exe' },
    { name: '@tailwindcss/oxide-win32-x64-msvc', binary: 'tailwindcss-oxide.win32-x64-msvc.node' },
    { name: 'lightningcss-win32-x64-msvc', binary: 'lightningcss.win32-x64-msvc.node' },
  ],
  'linux-x64': [
    { name: '@rollup/rollup-linux-x64-gnu', binary: 'rollup.linux-x64-gnu.node' },
    { name: '@esbuild/linux-x64', binary: path.join('bin', 'esbuild') },
    { name: '@tailwindcss/oxide-linux-x64-gnu', binary: 'tailwindcss-oxide.linux-x64-gnu.node' },
    { name: 'lightningcss-linux-x64-gnu', binary: 'lightningcss.linux-x64-gnu.node' },
  ],
};

const targetKey = `${process.platform}-${process.arch}`;
const checks = platformChecks[targetKey];
if (!checks) {
  console.log(`Platform ${targetKey}: skipping native binary check (lockfile check already passed).`);
  process.exit(0);
}

let failed = false;
for (const mod of checks) {
  try {
    const pkgJsonPath = require.resolve(`${mod.name}/package.json`, { paths: [rootDir] });
    const modDir = path.dirname(pkgJsonPath);
    const binPath = path.join(modDir, mod.binary);
    if (!fs.existsSync(binPath)) {
      console.error(`ERROR: Native binary missing for ${mod.name}: expected ${binPath}`);
      failed = true;
    } else {
      console.log(`Verified ${targetKey} native module: ${mod.name} -> ${mod.binary}`);
    }
  } catch (err) {
    console.error(
      `ERROR: Required native module ${mod.name} is not installed in node_modules (${err instanceof Error ? err.message : err}).`,
    );
    failed = true;
  }
}

if (failed) {
  process.exit(1);
}
console.log(`All ${targetKey} native platform dependencies verified successfully.`);
