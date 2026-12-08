/* Same-origin Google authorization service. No project content is stored here. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, sealed TEXT NOT NULL, expires INTEGER NOT NULL, workspace TEXT, renewal INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS oauth_transactions (id TEXT PRIMARY KEY, sealed TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires);
CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth_transactions(expires);
`;
const SCOPE='https://www.googleapis.com/auth/drive.file';
const SESSION='__Host-knot_session', TRANSACTION='__Host-knot_oauth';
const encoder=new TextEncoder(), decoder=new TextDecoder();
const base64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const unbase64=text=>Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const random=()=>base64(crypto.getRandomValues(new Uint8Array(32)));
const hash=async text=>base64(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(text))));
const failure=(status,message)=>Object.assign(Error(message),{status});
const cookie=(name,value,seconds)=>`${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
const cookies=request=>Object.fromEntries((request.headers.get('Cookie')||'').split(';').map(s=>s.trim().split('=')).filter(p=>p.length===2));
const validId=value=>typeof value==='string'&&/^[\w-]{1,200}$/.test(value);

async function receiveSealedReview(request, env, respond, nonce) {
 const maxBytes=8*1024*1024, prefix='sealed=';
 if(request.method!=='POST'||!env.SHUKI_REVIEW_ORIGIN||
    request.headers.get('Origin')!==env.SHUKI_REVIEW_ORIGIN||
    request.headers.get('Sec-Fetch-Mode')!=='navigate'||request.headers.get('Sec-Fetch-Dest')!=='document'){
   return respond({error:'Open this review from SHUKI.'},403);
 }
 if(request.headers.get('Content-Type')!=='application/x-www-form-urlencoded'||!request.body){
   return respond({error:'Review format unavailable.'},415);
 }
 const advertised=Number(request.headers.get('Content-Length'));
 if(advertised>maxBytes)return respond({error:'Review too large.'},413);
 const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
 let size=0, intro='', parts=[];
 try{
   while(true){
     const part=await reader.read();
     if(part.done)break;
     size+=part.value.byteLength;
     if(size>maxBytes){await reader.cancel();return respond({error:'Review too large.'},413);}
     let chunk=decoder.decode(part.value);
     if(intro.length<prefix.length){
       chunk=intro+chunk;
       intro=chunk.slice(0,prefix.length);
       if(!prefix.startsWith(intro)){await reader.cancel();return respond({error:'Invalid review.'},400);}
       chunk=chunk.slice(prefix.length);
     }
     if(/[^A-Za-z0-9_-]/.test(chunk)){await reader.cancel();return respond({error:'Invalid review.'},400);}
     if(chunk)parts.push(chunk);
   }
 }catch{
   return respond({error:'Invalid review.'},400);
 }finally{reader.releaseLock();}
 if(size<prefix.length+40||intro!==prefix)return respond({error:'Invalid review.'},400);
 const script=String.raw`
const status=document.getElementById('status');
const raw=value=>Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')),char=>char.charCodeAt(0));
const encoded=bytes=>btoa(Array.from(bytes,char=>String.fromCharCode(char)).join('')).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const limit=3*1024*1024;
const run=async()=>{
 const secret=location.hash.slice(1);
 history.replaceState(null,'',location.pathname);
 if(!/^[A-Za-z0-9_-]{43}$/.test(secret))throw Error();
 const element=document.getElementById('sealed');
 const sealed=raw(element.textContent);
 element.remove();
 const key=await crypto.subtle.importKey('raw',raw(secret),'AES-GCM',false,['decrypt']);
 const data=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:sealed.subarray(0,12)},key,sealed.subarray(12)));
 if(data.length<5)throw Error();
 const headerLength=new DataView(data.buffer).getUint32(0,true);
 if(!headerLength||headerLength>70000||headerLength>data.length-4)throw Error();
 const header=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(4,4+headerLength)));
 const {draft,entries}=header;
 if(!draft||draft.version!==1||!Array.isArray(entries)||!entries.length||entries.length>12)throw Error();
 const filenames=new Set(), images=[], info=[];
 let offset=4+headerLength;
 for(const entry of entries){
   const {name,type,size}=entry;
   if(typeof name!=='string'||name.length>255||name.startsWith('.')||!/^[^/\\:\x00-\x1f\x7f<>?"*|]+\.png$/i.test(name)||
      filenames.has(name)||!['image/webp','image/png'].includes(type)||!Number.isInteger(size)||size<1||size>limit||offset+size>data.length)throw Error();
   filenames.add(name);
   images.push(new Blob([data.subarray(offset,offset+size)],{type}));
   info.push([name,size,type]);
   offset+=size;
 }
 if(offset!==data.length)throw Error();
 const id=crypto.randomUUID(), cache=await caches.open('knot-shuki-transfer');
 const proposal=new TextEncoder().encode(JSON.stringify({...draft,transfer:id}));
 if(proposal.length>65536)throw Error();
 const now=Date.now();
 for(const request of await cache.keys()){
   const item=await cache.match(request);
   if(Number(item?.headers.get('Expires-At'))<now)await cache.delete(request);
 }
 await cache.put('/_shuki-images/'+id,new Response(new Blob(images),{headers:{
   'Files':encodeURIComponent(JSON.stringify(info)),'Expires-At':String(now+120000)
 }}));
 location.replace('/#shuki='+encoded(proposal));
};
run().catch(()=>{status.textContent='Knot could not open this review. Go back to SHUKI and tap Review in Knot again.';});
`;
 const head='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Opening Knot review</title><p id="status" role="status">Opening your Knot review…</p><script type="application/json" id="sealed">';
 const tail='</script><script nonce="'+nonce+'">'+script+'</script>';
 return new Response(new Blob([head,...parts,tail],{type:'text/html; charset=utf-8'}),{headers:{
   'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, private','Referrer-Policy':'no-referrer',
   'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Cross-Origin-Opener-Policy':'same-origin',
   'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
 }});
}

export function createWorker({fetcher=fetch,clock=Date.now}={}){
 const seconds=()=>Math.floor(clock()/1000);
 async function crypt(env,purpose,value,decrypt=false){
  const bytes=unbase64(env.TOKEN_KEY||'');
  if(bytes.length!==32)throw failure(503,'Sign-in service is not configured.');
  const key=await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,[decrypt?'decrypt':'encrypt']);
  if(decrypt){const data=unbase64(value);return JSON.parse(decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:encoder.encode(purpose)},key,data.slice(12))));}
  const iv=crypto.getRandomValues(new Uint8Array(12)),data=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:encoder.encode(purpose)},key,encoder.encode(JSON.stringify(value))));
  return base64(new Uint8Array([...iv,...data]));
 }
 function response(value,status=200,extra={}){
  return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store, private','Pragma':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'",...extra}});
 }
 function checkPost(request,env){
  if(request.method!=='POST')throw failure(405,'Use POST for this action.');
  if(request.headers.get('Origin')!==env.APP_ORIGIN||request.headers.get('X-Knot-Request')!=='1'||request.headers.get('Content-Type')!=='application/json')throw failure(403,'Open this action from Knot.');
  const site=request.headers.get('Sec-Fetch-Site');if(site&&site!=='same-origin')throw failure(403,'Cross-site action rejected.');
 }
 async function upstream(url,options){
  // Workers rejects redirect:'error' before sending a request. Inspect manual
  // responses instead, so credentials can never follow an upstream redirect.
  const result=await fetcher(url,{...options,redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(result.status>=300&&result.status<400)throw failure(502,'Google returned an unexpected redirect. Connection stopped.');
  const raw=await result.text();if(raw.length>32768)throw failure(502,'Google returned an oversized response.');
  let data;try{data=JSON.parse(raw);}catch{throw failure(502,'Google returned an unreadable response.');}
  if(!result.ok){if(data.error==='invalid_grant'||result.status===401)throw failure(401,'Google access expired or was revoked. Connect again.');throw failure(502,'Google is temporarily unavailable. Retry the connection.');}
  return data;
 }
 async function identity(token){
  const data=await upstream('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress,permissionId)',{headers:{Authorization:'Bearer '+token}});
  if(!validId(data.user?.permissionId))throw failure(502,'Google account identity could not be verified.');
  return data.user;
 }
 async function session(request,env){
  const raw=cookies(request)[SESSION];if(!raw||!/^[\w-]{43}$/.test(raw))throw failure(401,'Connect Google Drive to continue.');
  const id=await hash(raw),row=await env.AUTH_DB.prepare('SELECT * FROM sessions WHERE id = ? AND expires > ?').bind(id,seconds()).first();
  if(!row)throw failure(401,'Your session expired. Connect Google Drive again.');
  return {...row,data:await crypt(env,'session:'+id,row.sealed,true)};
 }
 async function renew(row,env){
  if(row.data.expires>clock()+60000)return row;
  const lock=await env.AUTH_DB.prepare('UPDATE sessions SET renewal = ? WHERE id = ? AND renewal < ? AND expires > ?').bind(seconds()+30,row.id,seconds(),seconds()).run();
  if(!lock.meta.changes){
   if(row.data.expires>clock()+5000)return row;
   throw failure(409,'Another tab is renewing this session. Retry the connection shortly.');
  }
  try{
   const result=await upstream('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'refresh_token',refresh_token:row.data.refresh,client_id:env.OAUTH_CLIENT_ID,client_secret:env.OAUTH_CLIENT_SECRET})});
   if(typeof result.access_token!=='string'||!Number.isFinite(result.expires_in)||result.expires_in<120)throw failure(502,'Google returned an invalid session.');
   const user=await identity(result.access_token);
   if(user.permissionId!==row.data.account.permissionId)throw failure(401,'Google account changed. Connect again.');
   const data={...row.data,account:user,access:result.access_token,expires:clock()+result.expires_in*1000,refresh:result.refresh_token||row.data.refresh};
   const sealed=await crypt(env,'session:'+row.id,data);
   const saved=await env.AUTH_DB.prepare('UPDATE sessions SET sealed = ?, renewal = 0 WHERE id = ? AND expires > ?').bind(sealed,row.id,seconds()).run();
   if(!saved.meta.changes)throw failure(401,'Your session ended. Connect again.');
   return {...row,sealed,data};
  }catch(error){if(error.status===401)await env.AUTH_DB.prepare('DELETE FROM sessions WHERE id = ?').bind(row.id).run();throw error;}
  finally{await env.AUTH_DB.prepare('UPDATE sessions SET renewal = 0 WHERE id = ?').bind(row.id).run();}
 }
 return {async fetch(request,env){
  const url=new URL(request.url);
  if(url.pathname==='/shuki-review'){
   if(url.origin!==env.APP_ORIGIN||url.search)return response({error:'Review unavailable.'},404);
   return receiveSealedReview(request,env,response,random());
  }
  if(url.pathname==='/shuki-transfer'){
   if(request.method!=='GET'||url.origin!==env.APP_ORIGIN)return response({error:'Transfer unavailable.'},404);
   const nonce=random();
   const headers={
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, private',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
    'Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    'Cross-Origin-Opener-Policy':'unsafe-none'
   };
   return new Response(`<!doctype html><meta charset="utf-8"><title>Open Knot review</title><p role="status">Loading SHUKI attachments…</p><script nonce="${nonce}">
const params=new URLSearchParams(location.hash.slice(1)), source=params.get('source'), id=params.get('id');
const fromLink=params.get('via')==='link', sender=fromLink?window.opener:null;
if(fromLink)window.opener=null;
history.replaceState(null,'',location.pathname);
const status=document.querySelector('p'), expires=Date.now()+120000;
if(!/^[a-f0-9-]{36}$/.test(id||'')||!source||!/^https:\\/\\//.test(source)&&!/^http:\\/\\/(127\\.0\\.0\\.1|localhost)(:\\d+)?$/.test(source)){
 status.textContent='Open this transfer from SHUKI.';
}else if(fromLink&&!sender){
 status.textContent='The browser opened Knot without a connection to SHUKI. Open SHUKI in a regular Chrome tab and tap the review link there.';
}else{
 let receiving=false;
 const waiting=setTimeout(()=>{
  status.textContent='Knot is waiting for SHUKI. Return to SHUKI to open a fresh review.';
 },30000);
 addEventListener('message',async event=>{
  const data=event.data;
  if(Date.now()>expires||event.origin!==source||data?.id!==id||!event.source||(sender&&event.source!==sender)||receiving)return;
  const reply=kind=>event.source.postMessage({kind,id},source);
  if(data.kind==='shuki-check'){reply('knot-ready');return;}
  if(data.kind!=='shuki-attachments')return;
  receiving=true;
  clearTimeout(waiting);
  try{
   const {files,draft}=data;
   if(typeof draft!=='string'||draft.length>88000||!/^[A-Za-z0-9_-]+$/.test(draft)||!Array.isArray(files)||!files.length||files.length>12||
      files.some(file=>!(file instanceof File)||!file.size||file.size>3*1024*1024||file.type!=='image/png'))throw Error();
   const cache=await caches.open('knot-shuki-transfer');
   const old=await cache.keys();
   for(const key of old){
    const prior=await cache.match(key);
    if(Number(prior?.headers.get('Expires-At'))<Date.now())await cache.delete(key);
   }
   await cache.put('/_shuki-images/'+id,new Response(new Blob(files),{headers:{
    'Files':encodeURIComponent(JSON.stringify(files.map(file=>[file.name,file.size]))),
    'Expires-At':String(expires)
   }}));
   reply('knot-received');
   location.replace('/#shuki='+draft);
  }catch{
   reply('knot-failed');status.textContent='Knot could not receive the attachments. Reopen the proposal from SHUKI.';
  }
 });
 if(sender)sender.postMessage({kind:'knot-ready',id},source);
}
</script>`,{headers});
  }

  if(request.method==='GET'&&['/sync-pilot','/sync-pilot/','/sync-pilot.html'].includes(url.pathname)){
   const target=new URL(request.url);target.pathname='/';
   return new Response(null,{status:302,headers:{Location:target.href,'Cache-Control':'no-store, private'}});
  }
  if(!url.pathname.startsWith('/auth/')){
   const asset=await env.ASSETS.fetch(request),result=new Response(asset.body,asset);
   result.headers.set('Content-Security-Policy',"frame-ancestors 'none'; base-uri 'none'");
   result.headers.set('X-Frame-Options','DENY');result.headers.set('Referrer-Policy','no-referrer');
   result.headers.set('Cross-Origin-Opener-Policy','same-origin-allow-popups');
   if(url.pathname==='/'||url.pathname==='/index.html')result.headers.set('Cache-Control','no-store, private');
   return result;
  }
  let clearTransaction=false,callbackStage=null;
  try{
   if(!env.AUTH_DB||!env.OAUTH_CLIENT_ID||!env.OAUTH_CLIENT_SECRET||!env.TOKEN_KEY)throw failure(503,'Sign-in service is not configured.');
   if(url.origin!==env.APP_ORIGIN||url.protocol!=='https:')throw failure(503,'Sign-in must use the configured HTTPS app address.');
   if(url.pathname==='/auth/start'){
    checkPost(request,env);
    let existing=null;try{existing=await session(request,env);}catch(error){if(error.status!==401)throw error;}
    const raw=random(),id=await hash(raw),state=random(),verifier=random(),completion=random();
    const data={state,verifier,completion,previous:existing?.id||null,owner:existing?.data.account.permissionId||null};
    const sealed=await crypt(env,'transaction:'+id,data);
    await env.AUTH_DB.batch([
     env.AUTH_DB.prepare('DELETE FROM oauth_transactions WHERE expires <= ?').bind(seconds()),
     env.AUTH_DB.prepare('DELETE FROM sessions WHERE expires <= ?').bind(seconds()),
     env.AUTH_DB.prepare('INSERT INTO oauth_transactions (id,sealed,expires) VALUES (?,?,?)').bind(id,sealed,seconds()+600)
    ]);
    const target=new URL('https://accounts.google.com/o/oauth2/v2/auth');
    target.search=new URLSearchParams({client_id:env.OAUTH_CLIENT_ID,redirect_uri:env.APP_ORIGIN+'/auth/callback',response_type:'code',scope:SCOPE,access_type:'offline',prompt:'consent',state,code_challenge:await hash(verifier),code_challenge_method:'S256'});
    return response({url:target.href,completion},200,{'Set-Cookie':cookie(TRANSACTION,raw,600)});
   }
   if(url.pathname==='/auth/callback'){
    callbackStage='validation';
    if(request.method!=='GET')throw failure(405,'Use the Google sign-in callback.');
    clearTransaction=true;
    const raw=cookies(request)[TRANSACTION];if(!raw||!/^[\w-]{43}$/.test(raw))throw failure(400,'Sign-in request expired. Close this window and try again.');
    callbackStage='transaction_read';
    const id=await hash(raw),row=await env.AUTH_DB.prepare('DELETE FROM oauth_transactions WHERE id = ? AND expires > ? RETURNING sealed').bind(id,seconds()).first();
    if(!row)throw failure(400,'Sign-in request expired or was already used.');
    callbackStage='transaction_decrypt';
    const transaction=await crypt(env,'transaction:'+id,row.sealed,true);
    if(url.searchParams.get('state')!==transaction.state||url.searchParams.has('error')||!url.searchParams.get('code'))throw failure(400,'Google sign-in was not completed. Close this window and try again.');
    callbackStage='existing_session';
    let previous=null;try{previous=await session(request,env);}catch(error){if(error.status!==401)throw error;}
    if((previous?.id||null)!==transaction.previous)throw failure(400,'The browser session changed during sign-in. Try again.');
    callbackStage='token_exchange';
    const result=await upstream('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',code:url.searchParams.get('code'),redirect_uri:env.APP_ORIGIN+'/auth/callback',client_id:env.OAUTH_CLIENT_ID,client_secret:env.OAUTH_CLIENT_SECRET,code_verifier:transaction.verifier})});
    if(typeof result.access_token!=='string'||!Number.isFinite(result.expires_in)||result.expires_in<120||!(result.scope||'').split(' ').includes(SCOPE))throw failure(400,'Google Drive permission was not granted.');
    callbackStage='google_identity';
    const account=await identity(result.access_token);
    if(transaction.owner&&transaction.owner!==account.permissionId)throw failure(409,'A different Google account was selected. Close this window and reconnect with the original account.');
    const refresh=result.refresh_token||previous?.data.refresh;
    if(typeof refresh!=='string'||!refresh)throw failure(400,'Google did not grant remembered access. Connect again and allow offline access.');
    callbackStage='session_encrypt';
    const sid=random(),sessionId=await hash(sid),data={refresh,access:result.access_token,expires:clock()+result.expires_in*1000,account};
    const sealed=await crypt(env,'session:'+sessionId,data);
    const writes=[env.AUTH_DB.prepare('INSERT INTO sessions (id,sealed,expires,workspace) VALUES (?,?,?,?)').bind(sessionId,sealed,seconds()+30*86400,previous?.workspace||null)];
    if(previous)writes.push(env.AUTH_DB.prepare('DELETE FROM sessions WHERE id = ?').bind(previous.id));
    callbackStage='session_write';
    await env.AUTH_DB.batch(writes);
    callbackStage='response';
    const nonce=random(),headers=new Headers({'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store, private','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cross-Origin-Opener-Policy':'same-origin-allow-popups','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`});
    headers.append('Set-Cookie',cookie(SESSION,sid,30*86400));headers.append('Set-Cookie',cookie(TRANSACTION,'',0));
    const completion=/^[\w-]{43}$/.test(transaction.completion)?transaction.completion:null;
    return new Response(`<!doctype html><title>Connected to Google Drive</title><p>Connected. Return to your original Knot window. You can close this window.</p><script nonce="${nonce}">
const signal={type:'knot-auth-complete'}, completion=${JSON.stringify(completion)};
if(completion&&typeof BroadcastChannel==='function'){
 const channel=new BroadcastChannel('knot-auth:'+completion);
 channel.postMessage(signal);
 channel.close();
}
try{window.opener?.postMessage(signal,location.origin)}catch{}
window.close();
</script>`,{headers});
   }
   checkPost(request,env);
   if(url.pathname==='/auth/logout'){
    const raw=cookies(request)[SESSION];if(raw)await env.AUTH_DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await hash(raw)).run();
    return response({signed_out:true},200,{'Set-Cookie':cookie(SESSION,'',0)});
   }

   const syncDefault=env.KNOT_SYNC_MODE==='default';
   const protocol=request.headers.get('X-Knot-Sync-Protocol');
   const currentEditor=protocol==='2'||protocol==='3';
   const workspaceFile=async (row,workspace)=>{
    const file=await upstream('https://www.googleapis.com/drive/v3/files/'+workspace+'?fields=id,mimeType,trashed,appProperties',
     {headers:{Authorization:'Bearer '+row.data.access}});
    if(file.id!==workspace||file.trashed||file.mimeType!=='application/vnd.google-apps.folder'||
       file.appProperties?.knotPilot!=='1'||file.appProperties?.kind!=='workspace') {
     throw failure(400,'Choose an accessible Knot workspace.');
    }
   };
   if(url.pathname==='/auth/sync-policy'){
    const row=await session(request,env);
    const text=await request.text();if(text.length>512)throw failure(413,'Sync policy request is too large.');
    let body;try{body=JSON.parse(text);}catch{throw failure(400,'Invalid sync policy request.');}
    const create=body?.create===true&&Object.keys(body).length===1;
    if(!create&&!validId(body?.workspace))throw failure(400,'Invalid workspace identifier.');
    const writes=syncDefault&&protocol==='3';
    if(writes&&!create)await workspaceFile(await renew(row,env),body.workspace);
    return response({workspace:create?null:body.workspace,writes});
   }
   if(url.pathname==='/auth/session'&&['default','reader-only'].includes(env.KNOT_SYNC_MODE)&&!currentEditor){
    await session(request,env);
    throw failure(426,'A Knot update is ready. Download any unsynced edits, then reopen Knot.');
   }
   if(url.pathname!=='/auth/session'&&url.pathname!=='/auth/workspace')throw failure(404,'Unknown sign-in action.');
   const row=await renew(await session(request,env),env);
   if(url.pathname==='/auth/workspace'){
    const text=await request.text();if(text.length>1024)throw failure(413,'Workspace request is too large.');
    let body;try{body=JSON.parse(text);}catch{throw failure(400,'Invalid workspace request.');}
    if(!validId(body.workspace))throw failure(400,'Invalid workspace identifier.');
    await workspaceFile(row,body.workspace);
    const saved=await env.AUTH_DB.prepare('UPDATE sessions SET workspace = ? WHERE id = ? AND expires > ?').bind(body.workspace,row.id,seconds()).run();
    if(!saved.meta.changes)throw failure(401,'Your session ended. Connect again.');
    return response({workspace:body.workspace});
   }
   return response({access_token:row.data.access,expires_at:row.data.expires,account:row.data.account,workspace:row.workspace});
  }catch(error){
   const status=error.status||503;
   return response({error:error.status?error.message:'Sign-in service is temporarily unavailable. Retry the connection.',...(callbackStage?{diagnostic:'callback_'+callbackStage+(error.status?'_rejected':'_runtime')}:{})},status,clearTransaction?{'Set-Cookie':cookie(TRANSACTION,'',0)}:{});
  }
 }};
}
export default createWorker();
