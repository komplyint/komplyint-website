// ID-002D: freeze the exact dependency graph that passed CI run 48885879538.
// Apply reviewed, hash-bound artifact patch; never resolve from registry here.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(process.argv[2]||'missing-upstream');
const revision='f880ef0fb5d9036863b7ff8215fbf01ee90db53f';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'});
const lock=resolve(root,'pnpm-lock.yaml'), workspace=resolve(root,'pnpm-workspace.yaml');
const patch=resolve(here,'security-lock-pinned.diff');
const beforeLock='86d6f6c211ac74e038d6d97fed3af50f9fd3ff378740a9390471315b6f33515e';
const beforeWorkspace='094941a534455561683e0f79acde48f7eef2ded529ab0d85f67dac62855c5d0d';
const afterLock='2ad85a89b998b6b6b190ff0a7a0a2f0996b843806d49de6d78200e4e3e2b6ddb';
const afterWorkspace='9731bfe2d35083ed7a713a8e2340b5c5c32eaa5bae616490e95288f1d8d82d3b';
const patchSha='0e20e3517d8b2aa3ab843f46d7e59dcdccf6faab8d56624f2458b97b45d51bfb';
if(git('rev-parse','HEAD').trim()!==revision ||
   sha(readFileSync(lock))!==beforeLock || sha(readFileSync(workspace))!==beforeWorkspace ||
   sha(readFileSync(patch))!==patchSha ||
   git('diff','--name-only','HEAD','--','pnpm-workspace.yaml','pnpm-lock.yaml').trim()) throw Error('Pinned security patch preimage mismatch');
const changedBefore=git('diff','--name-only','-z','HEAD').split('\0').filter(Boolean).sort();
git('apply','--unidiff-zero','--check',patch);
git('apply','--unidiff-zero',patch);
const expected=[...new Set([...changedBefore,'pnpm-workspace.yaml','pnpm-lock.yaml'])].sort();
const actual=git('diff','--name-only','-z','HEAD').split('\0').filter(Boolean).sort();
if(JSON.stringify(actual)!==JSON.stringify(expected) ||
   sha(readFileSync(lock))!==afterLock || sha(readFileSync(workspace))!==afterWorkspace ||
   git('diff','--name-only','HEAD','--','package.json','**/package.json','packages').trim()) throw Error('Unexpected lock output or source modification');
const evidence=resolve(here,'dependency-evidence');
mkdirSync(evidence,{recursive:true});
writeFileSync(resolve(evidence,'pnpm-lock.yaml'),readFileSync(lock));
writeFileSync(resolve(evidence,'pnpm-workspace.yaml'),readFileSync(workspace));
writeFileSync(resolve(evidence,'security-lock.diff'),git('diff','HEAD','--','pnpm-workspace.yaml','pnpm-lock.yaml'));
writeFileSync(resolve(evidence,'security-lock-receipt.json'),JSON.stringify({
  upstream:revision, upstreamLockSha256:beforeLock, resolvedLockSha256:afterLock,
  workspaceSha256:afterWorkspace, patchSha256:patchSha,
  previousAuditRun:48885879538, previousAuditJob:150339527939,
  previousArtifact:16573282862, previousArtifactSha256:'1cd556f1b1230a534386bf5306f943eef51c41e4513e73bc7fb801a05d1aff3c',
  overrides:{'cross-spawn@>=7.0.0 <7.1.1':'7.1.1','dompurify@>=3.0.0 <3.5.0':'3.5.0'},
  sourceChanges:[], status:'EXACT_PREVIOUS_AUDITED_LOCK_REAPPLIED', releaseRequiresFreshFrozenInstallAndAudit:true
},null,2)+'\n');
console.log('PASS: identical audited lock and workspace restored; fresh frozen install and audit mandatory');
