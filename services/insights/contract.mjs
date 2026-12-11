import { readFileSync } from 'node:fs'
import { createHash, timingSafeEqual } from 'node:crypto'
export const schema = JSON.parse(readFileSync(new URL('./event-schema.json', import.meta.url), 'utf8'))
export const registry = JSON.parse(readFileSync(new URL('./feature-registry.json', import.meta.url), 'utf8'))
export const products = {website:'Komplyint',finance:'Komplasku',scope:'Kompscope',connect:'Kompconnect'}
export const featureKey = (product,feature) => product+'/'+feature
export const byFeature = new Map(registry.features.map(f=>[featureKey(f.product,f.feature_id),f]))
export const schemaKeys = Object.keys(schema.properties)
export const actions = schema.properties.action.enum
export const modes = schema.properties.measurement_mode.enum
const aggregateActions = ['view','complete','failure','request_accepted']
const fullSha = /^[a-f0-9]{40}$/
const hashPattern = /^[a-f0-9]{64}$/
export const hash = value => createHash('sha256').update(value).digest('hex')
export function eventDigest(event){
  return hash(JSON.stringify(Object.fromEntries(schemaKeys.filter(k=>Object.hasOwn(event,k)).map(k=>[k,event[k]]))))
}
export function eventError(event,grant,environment){
  if(!event||typeof event!=='object'||Array.isArray(event))return 'invalid_event'
  for(const key of Object.keys(event))if(!Object.hasOwn(schema.properties,key))return 'unknown_field'
  for(const key of schema.required)if(!Object.hasOwn(event,key))return 'missing_field'
  for(const [key,value] of Object.entries(event)){
    const rule=schema.properties[key]
    if(typeof value!=='string'||value.length>100)return 'invalid_field'
    if(rule.const!==undefined&&value!==rule.const)return 'invalid_field'
    if(rule.enum&&!rule.enum.includes(value))return 'invalid_field'
    if(rule.pattern&&!new RegExp(rule.pattern).test(value))return 'invalid_field'
  }
  if((event.action==='failure')!==Object.hasOwn(event,'error_code'))return 'invalid_error_code'
  if(event.measurement_mode==='synthetic'&&event.environment==='production')return 'invalid_mode'
  if(event.measurement_mode==='approved_server_aggregate'&&!aggregateActions.includes(event.action))return 'invalid_mode_action'
  if(!grant||event.product!==grant.product||event.release_id!==grant.release_id||
    event.environment!==environment||event.environment!==grant.environment||event.measurement_mode!==grant.measurement_mode)return 'grant_mismatch'
  const f=byFeature.get(featureKey(event.product,event.feature_id))
  if(!f||![...f.required_events,...f.optional_events].includes(event.action))return 'unregistered_action'
  if(!Object.hasOwn(grant.features,event.feature_id)||!grant.features[event.feature_id].includes(event.action))return 'unapproved_action'
  return null
}
export function loadGrants(input,environment,{productionEnabled=false}={}){
  if(!['test','staging','production'].includes(environment))throw Error('invalid environment')
  if(!Array.isArray(input)||input.length>100)throw Error('invalid grants')
  const ids=new Set(), hashes=new Set()
  return input.map(g=>{
    if(!g||typeof g!=='object'||!['id','token_sha256','product','release_id','environment','measurement_mode','features','valid_until','approval_ref'].every(k=>Object.hasOwn(g,k)))throw Error('invalid grant')
    if(!/^[a-z0-9_-]{1,64}$/.test(g.id)||ids.has(g.id)||!hashPattern.test(g.token_sha256)||hashes.has(g.token_sha256))throw Error('invalid grant identity')
    ids.add(g.id);hashes.add(g.token_sha256)
    if(!Object.hasOwn(products,g.product)||!fullSha.test(g.release_id)||g.environment!==environment||!modes.includes(g.measurement_mode))throw Error('invalid grant scope')
    if(!Number.isFinite(Date.parse(g.valid_until))||typeof g.approval_ref!=='string'||!g.approval_ref.trim()||g.approval_ref.length>300)throw Error('invalid grant approval')
    if(environment==='production'&&(!productionEnabled||g.measurement_mode==='synthetic'))throw Error('production collection disabled or invalid')
    if(environment!=='production'&&g.measurement_mode!=='synthetic')throw Error('initial stage only permits synthetic measurement')
    if(!g.features||Array.isArray(g.features)||typeof g.features!=='object'||!Object.keys(g.features).length)throw Error('empty grant features')
    for(const [name,allowed] of Object.entries(g.features)){
      const f=byFeature.get(featureKey(g.product,name))
      if(!f||!Array.isArray(allowed)||!allowed.length||new Set(allowed).size!==allowed.length||allowed.some(a=>![...f.required_events,...f.optional_events].includes(a)||(g.measurement_mode==='approved_server_aggregate'&&!aggregateActions.includes(a))))throw Error('invalid grant action')
    }
    return Object.freeze({...g,features:Object.freeze(Object.fromEntries(Object.entries(g.features).map(([k,v])=>[k,Object.freeze([...v])])))})
  })
}
export function authenticateProducer(header,grants,now=Date.now()){
  if(typeof header!=='string'||!/^Bearer [A-Za-z0-9_-]{43,128}$/.test(header))return null
  const digest=Buffer.from(hash(header.slice(7)),'hex')
  let result=null
  for(const g of grants){
    if(timingSafeEqual(digest,Buffer.from(g.token_sha256,'hex'))&&Date.parse(g.valid_until)>now)result=g
  }
  return result
}
export function readFilters(url,environment){
  const q=url.searchParams
  if([...q.keys()].some(k=>!['product','feature','release','period','mode','theme'].includes(k))||[...new Set(q.keys())].some(k=>q.getAll(k).length!==1))throw Error('invalid filter')
  const product=q.get('product')||'all',feature=q.get('feature')||'',release=q.get('release')||'',period=Number(q.get('period')||30)
  const mode=q.get('mode')||(environment==='production'?'consented_product':'synthetic')
  const theme=q.get('theme')||'dark'
  if(product!=='all'&&!Object.hasOwn(products,product))throw Error('invalid product')
  if(feature&&(product==='all'||!byFeature.has(featureKey(product,feature))))throw Error('invalid feature')
  if(release&&!fullSha.test(release))throw Error('invalid release')
  if(![7,30,90,365].includes(period)||!['dark','light'].includes(theme))throw Error('invalid display')
  if(environment==='production'?!['consented_product','approved_server_aggregate'].includes(mode):mode!=='synthetic')throw Error('invalid mode')
  return {product,feature,release,period,mode,theme}
}
