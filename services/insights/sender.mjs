import { randomUUID } from 'node:crypto'
// Server-side reference adapter. Never bundle the token in browser code.
// The caller owns legal/consent validation, approved action semantics and feature integration.
export function createSender({origin,token,product,release_id,environment,measurement_mode,fetchImpl=fetch}){
  const url=new URL('/_ingest/v1/events',origin)
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['127.0.0.1','localhost','insights'].includes(url.hostname)))throw Error('unapproved transport')
  if(url.username||url.password||url.search||url.hash)throw Error('invalid collector origin')
  return async function emit({feature_id,action,event_id=randomUUID(),language,source_channel,error_code,duration_bucket,consentVerified=false,serverActionApproved=false}){
    if(measurement_mode==='consented_product'&&!consentVerified)return {sent:false,reason:'consent_off'}
    if(measurement_mode==='approved_server_aggregate'&&!serverActionApproved)return {sent:false,reason:'not_approved'}
    if(measurement_mode==='synthetic'&&environment==='production')return {sent:false,reason:'invalid_environment'}
    const body={schema_version:'1.1.0',event_id,product,feature_id,action,release_id,environment,measurement_mode}
    for(const [k,v] of Object.entries({language,source_channel,error_code,duration_bucket}))if(v!==undefined)body[k]=v
    try{
      const r=await fetchImpl(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(1500)})
      if(!r.ok)return {sent:false,reason:'collector_rejected'}
      const result=await r.json()
      return {sent:result.ok===true,duplicate:result.duplicate===true,event_id}
    }catch{return {sent:false,reason:'collector_unavailable'}}
  }
}
