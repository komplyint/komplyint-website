// ID-002D: narrow, documented dependency security repair after the exact
// upstream presentation overlay has passed its own integrity checks.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || 'missing-upstream');
const revision = 'f880ef0fb5d9036863b7ff8215fbf01ee90db53f';
const git = (...args) => execFileSync('git', ['-C', root, ...args], {encoding:'utf8'});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const blob = bytes => createHash('sha1').update(Buffer.from('blob '+bytes.length+'\0')).update(bytes).digest('hex');
const workspace = resolve(root, 'pnpm-workspace.yaml');
const lock = resolve(root, 'pnpm-lock.yaml');
const before = readFileSync(workspace);
const originalLock = readFileSync(lock);
if (git('rev-parse','HEAD').trim() !== revision ||
    blob(before) !== '87795080a5185e4eacd4f0f713679fb4a6b42308' ||
    git('diff','--name-only','HEAD','--','pnpm-workspace.yaml','pnpm-lock.yaml').trim()) {
  throw Error('Dependency repair requires the pristine pinned workspace and lock');
}
if (!before.toString().includes('\noverrides:\n') || !before.toString().endsWith('\n')) throw Error('Unexpected workspace layout');
const changedBefore = git('diff','--name-only','-z','HEAD').split('\0').filter(Boolean).sort();
// Exact versions from the failed production audit, same major only.
// Login: foreground-child -> cross-spawn. Console (whole-workspace audit):
// posthog-js -> dompurify. Remove these temporary pins when upstream locks
// contain the fixes. No advisory is ignored and no audit level is lowered.
const repair = [
  '  # GHSA-ghv9-86vm-4v8m / GHSA-m6qr-m48x-3xhh / GHSA-w3gc-668g-rf8f',
  '  "cross-spawn@>=7.0.0 <7.1.1": "7.1.1"',
  '  # GHSA-hrxw-jjj6-2g2j; console-only graph finding, same-major repair',
  '  "dompurify@>=3.0.0 <3.5.0": "3.5.0"',
].join('\n')+'\n';
writeFileSync(workspace, Buffer.concat([before,Buffer.from(repair)]));
execFileSync('pnpm',['install','--lockfile-only','--no-frozen-lockfile','--ignore-scripts'],{cwd:root,stdio:'inherit'});
const expected = [...new Set([...changedBefore,'pnpm-workspace.yaml','pnpm-lock.yaml'])].sort();
const actual = git('diff','--name-only','-z','HEAD').split('\0').filter(Boolean).sort();
if (JSON.stringify(actual)!==JSON.stringify(expected) ||
    git('diff','--name-only','HEAD','--','package.json','**/package.json','packages').trim()) {
  throw Error('Unapproved source or manifest mutation during lock resolution');
}
const resolvedLock = readFileSync(lock);
if (sha(originalLock) === sha(resolvedLock)) throw Error('Dependency resolution did not update lock');
const evidence=resolve(here,'dependency-evidence');
mkdirSync(evidence,{recursive:true});
writeFileSync(resolve(evidence,'pnpm-lock.yaml'),resolvedLock);
writeFileSync(resolve(evidence,'pnpm-workspace.yaml'),readFileSync(workspace));
writeFileSync(resolve(evidence,'security-lock.diff'),git('diff','HEAD','--','pnpm-workspace.yaml','pnpm-lock.yaml'));
writeFileSync(resolve(evidence,'security-lock-receipt.json'),JSON.stringify({
  upstream:revision, upstreamLockSha256:sha(originalLock),resolvedLockSha256:sha(resolvedLock),
  workspaceSha256:sha(readFileSync(workspace)),
  overrides:{'cross-spawn@>=7.0.0 <7.1.1':'7.1.1','dompurify@>=3.0.0 <3.5.0':'3.5.0'},
  sourceChanges:[], status:'RESOLVED_NOT_AUDITED', releaseRequiresFrozenInstallAndAudit:true
},null,2)+'\n');
console.log('PASS: narrow dependency repair, lock and diff captured; audit still mandatory');
