const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex, nofollow, noarchive','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Permissions-Policy':'camera=(), microphone=(), geolocation=()'}
export function send(res,status,value,contentType='application/json; charset=utf-8',pageKind=''){
  const body=contentType.startsWith('application/json')?JSON.stringify(value):value
  // Same-origin form navigation must retain a real Origin header; cross-origin
  // referrers remain forbidden. Only the identity entry may follow a form
  // redirect to our single pinned HTTPS issuer. API/callback defaults stay strict.
  const identity=pageKind==='identity'||pageKind==='identity-google'
  const pageHeaders=identity||pageKind==='admin'?{'Referrer-Policy':'same-origin'}:{}
  if(identity)pageHeaders['Content-Security-Policy']=headers['Content-Security-Policy'].replace("form-action 'self';","form-action 'self' https://auth.komplyint.fi"+(pageKind==='identity-google'?" https://accounts.google.com":"")+";")
  res.writeHead(status,{...headers,...pageHeaders,'Content-Type':contentType,'Content-Length':Buffer.byteLength(body)})
  res.end(body)
}
export const deny=(res,status=404)=>send(res,status,{ok:false,error:'not_available'})
