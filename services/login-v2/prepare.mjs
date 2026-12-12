// Build-time only, exact source pin and preimage checks. No production access.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const here=dirname(fileURLToPath(import.meta.url)), repo=resolve(here,'../..')
const target=resolve(process.argv[2]||'missing-upstream')
const m=JSON.parse(readFileSync(resolve(here,'manifest.json'),'utf8'))
const git=(...args)=>execFileSync('git',['-C',target,...args],{encoding:'utf8'}).trim()
const hash=b=>createHash('sha256').update(b).digest('hex')
const blob=b=>createHash('sha1').update(Buffer.from('blob '+b.length+'\0')).update(b).digest('hex')
if(git('rev-parse','HEAD')!==m.revision)throw Error('Upstream revision mismatch')
if(git('status','--porcelain','--untracked-files=all'))throw Error('Upstream checkout must be clean')
const license=readFileSync(resolve(target,m.license))
if(blob(license)!==m.licenseBlob)throw Error('License mismatch')
const changed=[]
const install=(path,bytes)=>{const f=resolve(target,path);mkdirSync(dirname(f),{recursive:true});writeFileSync(f,bytes);changed.push({path,sha256:hash(bytes)})}
for(const x of m.edits){
  const f=resolve(target,x.path)
  if(x.preimage?(!existsSync(f)||blob(readFileSync(f))!==x.preimage):existsSync(f))throw Error('Unexpected source preimage: '+x.path)
  install(x.path,readFileSync(resolve(here,x.overlay)))
}
for(const x of m.assets){
  const b=readFileSync(resolve(repo,x.from))
  if(hash(b)!==x.sha256||existsSync(resolve(target,x.to)))throw Error('Asset integrity mismatch: '+x.from)
  install(x.to,b)
}
// Keep upstream locale messages and policies, only substitute brand mentions
// in the common title and registration description (not external IdP names).
const locales=resolve(target,'apps/login/locales')
for(const name of readdirSync(locales).filter(n=>n.endsWith('.json')).sort()){
  const p='apps/login/locales/'+name
  const b=readFileSync(resolve(target,p)), j=JSON.parse(b)
  if(blob(b)!==git('rev-parse','HEAD:'+p))throw Error('Locale source mismatch: '+p)
  let dirty=false
  if(typeof j.common?.title==='string'&&/zitadel/i.test(j.common.title)){j.common.title='Komplyint ID';dirty=true}
  if(typeof j.register?.description==='string'&&/zitadel/i.test(j.register.description)){j.register.description=j.register.description.replace(/zitadel/gi,'Komplyint');dirty=true}
  // Clarify the owner-reported English "Loginname" without changing any
  // identifier validation. When phone and email are both allowed, keep all
  // supported methods visible. The customer policy disables phone login.
  if(name==='en.json'){
    if(j.loginname?.labels?.loginname!=='Loginname'||j.loginname.labels.usernameOrEmail!=='Username or email')throw Error('English login label preimage mismatch')
    j.loginname.labels.loginname='Email, username or phone number'
    j.loginname.labels.usernameOrEmail='Email or username'
    dirty=true
  }
  if(dirty)install(p,Buffer.from(JSON.stringify(j,null,2)+'\n'))
}
install('apps/login/public/komplyint/LICENSE-login.txt',license)
// NUL-delimited raw porcelain preserves the leading space in an unstaged M.
// Never trim the complete status output before removing its status columns.
const rawStatus=execFileSync('git',['-C',target,'status','--porcelain=v1','-z','--untracked-files=all'],{encoding:'utf8'})
const actual=rawStatus.split('\0').filter(Boolean).map(s=>{if(![' M ','?? '].includes(s.slice(0,3)))throw Error('Unexpected change type: '+s.slice(0,3));return s.slice(3)}).sort()
const expected=changed.map(x=>x.path).sort()
if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Unexpected changed files: '+actual.join(','))
// Runtime/security handlers, lockfiles and package manifests must remain byte-identical.
for(const p of ['apps/login/src/lib/server','apps/login/src/app/login','apps/login/src/lib/cookies.ts','apps/login/src/lib/session-cookie-signature.ts','apps/login/src/proxy.ts','apps/login/src/lib/csp.ts','pnpm-lock.yaml','apps/login/package.json','packages']){
  if(git('diff','--name-only','HEAD','--',p))throw Error('Security/dependency source changed: '+p)
}
writeFileSync(resolve(here,'overlay-receipt.json'),JSON.stringify({upstream:m.revision,changed},null,2)+'\n')
console.log('PASS: exact donor, original artwork, isolated presentation-only changes, authentication handlers unchanged')
