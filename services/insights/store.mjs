import { DatabaseSync } from 'node:sqlite'
import { eventDigest, registry, featureKey } from './contract.mjs'
const DAY=86400000
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Helsinki',year:'numeric',month:'2-digit',day:'2-digit'})
export function dayKey(now){
  const parts=Object.fromEntries(formatter.formatToParts(new Date(now)).map(p=>[p.type,p.value]))
  return parts.year+'-'+parts.month+'-'+parts.day
}
function shift(day,days){return new Date(Date.parse(day+'T00:00:00Z')+days*DAY).toISOString().slice(0,10)}
function oldMonth(day){
  const d=new Date(day+'T00:00:00Z'), n=d.getUTCDate()
  d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-13)
  const next=new Date(d);next.setUTCMonth(next.getUTCMonth()+1);next.setUTCDate(0)
  d.setUTCDate(Math.min(n,next.getUTCDate()))
  return d.toISOString().slice(0,10)
}
const keyCols=['day','product','feature','release','mode','action','language','channel','error','duration']
const DASH_ACTIONS=['view','start','complete','failure','export_complete','feedback_open','help_open','request_accepted','step_complete','tool_open']
export function openStore(path,environment,{dailyLimit=50000}={}){
  if(!['test','staging','production'].includes(environment))throw Error('invalid store environment')
  const db=new DatabaseSync(path)
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;')
  const meta=db.prepare('SELECT value FROM meta WHERE key=?')
  const existing=meta.get('environment')
  if(existing&&existing.value!==environment){db.close();throw Error('database environment mismatch')}
  db.prepare('INSERT OR IGNORE INTO meta VALUES (?,?)').run('environment',environment)
  db.prepare('INSERT OR IGNORE INTO meta VALUES (?,?)').run('schema','1')
  if(meta.get('schema').value!=='1'){db.close();throw Error('database schema mismatch')}
  db.exec('CREATE TABLE IF NOT EXISTS dedupe (id TEXT PRIMARY KEY, digest TEXT NOT NULL, received_at INTEGER NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS dedupe_time ON dedupe(received_at);')
  db.exec('CREATE TABLE IF NOT EXISTS daily ('+keyCols.map(c=>c+' TEXT NOT NULL').join(',')+', n INTEGER NOT NULL CHECK(n>0), last_at INTEGER NOT NULL, PRIMARY KEY('+keyCols.join(',')+')) STRICT;')
  db.exec('CREATE INDEX IF NOT EXISTS daily_feature ON daily(product,feature,release,mode,day);')
  const get=db.prepare('SELECT digest FROM dedupe WHERE id=?')
  const insert=db.prepare('INSERT INTO dedupe(id,digest,received_at) VALUES (?,?,?)')
  const roll=db.prepare('INSERT INTO daily('+keyCols.join(',')+',n,last_at) VALUES ('+keyCols.map(()=>'?').join(',')+',1,?) ON CONFLICT('+keyCols.join(',')+') DO UPDATE SET n=n+1,last_at=MAX(last_at,excluded.last_at)')
  const quota=db.prepare('SELECT COALESCE(SUM(n),0) AS n FROM daily WHERE day=? AND product=?')
  function record(event,now=Date.now()){
    if(event.environment!==environment)throw Error('store environment mismatch')
    const digest=eventDigest(event), day=dayKey(now)
    db.exec('BEGIN IMMEDIATE')
    try{
      const existing=get.get(event.event_id)
      if(existing){db.exec('COMMIT');return existing.digest===digest?'duplicate':'conflict'}
      if(quota.get(day,event.product).n>=dailyLimit){db.exec('ROLLBACK');return 'quota'}
      insert.run(event.event_id,digest,now)
      roll.run(day,event.product,event.feature_id,event.release_id,event.measurement_mode,event.action,event.language||'',event.source_channel||'',event.error_code||'',event.duration_bucket||'',now)
      db.exec('COMMIT')
      return 'accepted'
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function prune(now=Date.now()){
    db.exec('BEGIN IMMEDIATE')
    try{
      const ids=db.prepare('DELETE FROM dedupe WHERE received_at<?').run(now-30*DAY).changes
      const rollups=db.prepare('DELETE FROM daily WHERE day<?').run(oldMonth(dayKey(now))).changes
      db.exec('COMMIT');return {ids,rollups}
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  function summary(filters,grants,now=Date.now()){
    const end=dayKey(now),start=shift(end,1-filters.period)
    const conditions=['mode=?'],params=[filters.mode]
    if(filters.product!=='all'){conditions.push('product=?');params.push(filters.product)}
    if(filters.feature){conditions.push('feature=?');params.push(filters.feature)}
    if(filters.release){conditions.push('release=?');params.push(filters.release)}
    const where=conditions.join(' AND ')
    const query=(sql,args)=>db.prepare(sql).all(...args)
    const historical=query('SELECT product,feature,action,MAX(last_at) AS last_at FROM daily WHERE '+where+' GROUP BY product,feature,action',params)
    const observed=query('SELECT product,feature,action,SUM(n) AS n FROM daily WHERE '+where+' AND day BETWEEN ? AND ? GROUP BY product,feature,action',[...params,start,end])
    const trends=query("SELECT day,SUM(CASE WHEN action='complete' THEN n ELSE 0 END) AS completed,SUM(CASE WHEN action='view' THEN n ELSE 0 END) AS views FROM daily WHERE "+where+' AND day BETWEEN ? AND ? GROUP BY day ORDER BY day',[...params,start,end])
    const hist=new Map(historical.map(r=>[featureKey(r.product,r.feature)+'/'+r.action,r.last_at]))
    const counts=new Map(observed.map(r=>[featureKey(r.product,r.feature)+'/'+r.action,r.n]))
    const active=grants.filter(g=>g.environment===environment&&g.measurement_mode===filters.mode&&Date.parse(g.valid_until)>now&&(!filters.release||g.release_id===filters.release))
    const rows=registry.features.filter(f=>(filters.product==='all'||f.product===filters.product)&&(!filters.feature||f.feature_id===filters.feature)).map(f=>{
      const key=featureKey(f.product,f.feature_id), allowed=new Set(active.filter(g=>g.product===f.product).flatMap(g=>g.features[f.feature_id]||[]))
      const metrics={},last=[]
      for(const action of DASH_ACTIONS){
        const id=key+'/'+action
        // Actual previously observed coverage is required before displaying a zero.
        metrics[action]=counts.has(id)?counts.get(id):hist.has(id)&&allowed.has(action)?0:null
        if(hist.has(id))last.push(hist.get(id))
      }
      const lastAt=last.length?Math.max(...last):null
      const coverage=f.required_events.filter(a=>hist.has(key+'/'+a)).length
      const complete=metrics.complete,startCount=metrics.start,fail=metrics.failure
      return {product:f.product,feature_id:f.feature_id,title:f.title,definition:f.definition_of_complete,source_card:f.source_card,
        status:lastAt===null?(allowed.size?'Awaiting first event':'Not measured'):allowed.size?(now-lastAt>7*DAY?'Stale — no event in 7 days':'Measured'):'Historical — inactive',
        metrics,coverage,required:f.required_events.length,last_at:lastAt,approved_actions:[...allowed],
        completion_proxy:complete!==null&&startCount!==null&&startCount>0?complete/startCount:null,
        error_rate:complete!==null&&fail!==null&&complete+fail>0?fail/(complete+fail):null}
    })
    const segments={}
    if(filters.feature){
      for(const col of ['language','channel','error','duration']){
        const values=query("SELECT "+col+" AS value,SUM(n) AS n FROM daily WHERE "+where+" AND day BETWEEN ? AND ? AND "+col+"<>'' GROUP BY "+col+" ORDER BY n DESC,value",[...params,start,end])
        segments[col]=values.map(r=>({value:r.value,n:environment==='production'&&r.n<10?null:r.n}))
      }
    }
    const releases=query('SELECT DISTINCT release FROM daily WHERE mode=? ORDER BY release',[filters.mode]).map(r=>r.release)
    return {environment,mode:filters.mode,from:start,to:end,timezone:'Europe/Helsinki',filters,rows,trends,segments,releases:[...new Set([...releases,...active.map(g=>g.release_id)])].sort(),generated_at:now}
  }
  return {record,summary,prune,close:()=>db.close()}
}
