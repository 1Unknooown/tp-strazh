/* Firebase REST transport. Only the authenticated host runs the simulation.
   The database rules allow guests to submit a request and read their own view. */
const Relay=(()=>{
const C=window.STRAZH_CONFIG||{}, tokenKeys={guest:'strazh.guest.v1',host:'strazh.host.v1'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const id=()=>crypto.randomUUID().replaceAll('-','');
const configured=()=>typeof C.apiKey==='string'&&C.apiKey.length>12&&/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(firebaseio\.com|firebasedatabase\.app)\/?$/i.test(C.databaseURL||'');
const checkRoom=room=>/^\d{8}$/.test(room);
const jsonHeaders={'Content-Type':'application/json'};
const timeout=()=>AbortSignal.timeout?AbortSignal.timeout(14000):undefined;
const storage=kind=>kind==='host'?sessionStorage:localStorage;
function saved(kind){try{return JSON.parse(storage(kind).getItem(tokenKeys[kind])||'null')}catch{return null}}
function save(kind,x){storage(kind).setItem(tokenKeys[kind],JSON.stringify(x));return x}
function signOut(){sessionStorage.removeItem(tokenKeys.host)}
const errors={INVALID_LOGIN_CREDENTIALS:'Неверная почта или пароль',EMAIL_NOT_FOUND:'Неверная почта или пароль',INVALID_PASSWORD:'Неверная почта или пароль',OPERATION_NOT_ALLOWED:'В Firebase не включён нужный способ входа',TOO_MANY_ATTEMPTS_TRY_LATER:'Слишком много попыток. Подождите немного.',API_KEY_INVALID:'Проверьте apiKey в config.js',PERMISSION_DENIED:'Firebase отклонил запрос. Проверьте правила доступа.'};
async function authRequest(path,body,refresh=false){
 if(!configured())throw Error('Сначала настройте Firebase (config.js)');
 const host=refresh?'https://securetoken.googleapis.com/v1/token':'https://identitytoolkit.googleapis.com/v1/accounts:'+path;
 const r=await fetch(host+'?key='+encodeURIComponent(C.apiKey),{method:'POST',headers:refresh?{'Content-Type':'application/x-www-form-urlencoded'}:jsonHeaders,body:refresh?new URLSearchParams(body):JSON.stringify(body),signal:timeout()});
 const x=await r.json(); if(!r.ok){const msg=x.error?.message||'Ошибка входа';throw Error(errors[msg]||msg)}
 return {uid:x.localId||x.user_id,idToken:x.idToken||x.id_token,refreshToken:x.refreshToken||x.refresh_token,until:Date.now()+Number(x.expiresIn||x.expires_in||3600)*1000};
}
async function signIn(email,password){const a=await authRequest('signInWithPassword',{email,password,returnSecureToken:true});return save('host',a)}
async function identity(kind){
 let a=saved(kind);
 if(a&&a.until>Date.now()+90000)return a;
 if(a?.refreshToken){try{return save(kind,await authRequest('',{grant_type:'refresh_token',refresh_token:a.refreshToken},true))}catch(e){if(kind==='host'){signOut();throw Error('Войдите как ведущий снова')}storage(kind).removeItem(tokenKeys[kind]);}}
 if(kind==='host')throw Error('Войдите как ведущий');
 return save(kind,await authRequest('signUp',{returnSecureToken:true}));
}
async function db(a,path,method='GET',value,headers={}){
 if(!configured())throw Error('Сначала настройте Firebase (config.js)');
 const url=C.databaseURL.replace(/\/$/,'')+'/'+path+'.json?auth='+encodeURIComponent(a.idToken);
 const res=await fetch(url,{method,headers:{...(method==='GET'?{}:jsonHeaders),...headers},body:value===undefined?undefined:JSON.stringify(value),cache:'no-store',signal:timeout()});
 let x=await res.json();
 if(res.status===412)return {conflict:true,value:x,etag:res.headers.get('etag')};
 if(!res.ok){const e=Error(res.status===401||res.status===403?'Запрос запрещён правилами Firebase':(x?.error||'Ошибка связи с Firebase'));e.status=res.status;throw e}
 return {value:x,etag:res.headers.get('etag')};
}
function normalize(r){r.users=Array.isArray(r.users)?r.users:[];r.events=Array.isArray(r.events)?r.events:[];r.hist=Array.isArray(r.hist)?r.hist:[r.s.level];return r}
function buildCore(r,acks={},now=Date.now()){
 const views={};
 for(const u of r.users){
  const base=u.blocked?{blocked:true,id:u.id}:{...Engine.state(r.s),id:u.id,name:u.name,role:u.role,bad:!!u.bad,note:u.note||''};
  views[u.key]={...base,...(acks[u.key]||{})};
 }
 for(const [uid,ack] of Object.entries(acks))if(!views[uid])views[uid]={join:true,locked:r.locked,...ack};
 return {meta:{locked:r.locked,until:r.until,seen:now},private:r,views,acks};
}
function newSession(owner,room,until=Date.now()+24*3600000){return {...Engine.fresh(),owner,room,until}}
function applyMailbox(r,acks,inbox,presence,now){
 for(const u of r.users){const seen=presence?.[u.key];if(Number.isFinite(seen)&&seen<=now+10000&&seen>Number(u.seen||0))u.seen=seen}
 for(const [uid,req] of Object.entries(inbox||{}).slice(0,100)){
  if(!req||typeof req.id!=='string'||acks[uid]?.ack===req.id)continue;
  const u=r.users.find(x=>x.key===uid);
  let result;
  if(req.act==='join'&&!u){
   result=Engine.processRoom(r,{act:'join',key:uid,name:req.name},now);
   if(result.key){const joined=r.users.at(-1);joined.key=uid;joined.seen=now;result={...result,key:uid}}
  }else if(!u)result={error:'Сначала войдите в цех'};
  else if(req.act==='join')result={};
  else if(req.act==='read'||Object.hasOwn(Engine.specs,req.act))result=Engine.processRoom(r,{act:req.act,key:uid,value:req.value},now);
  else result={error:'Команда недоступна'};
  acks[uid]={ack:req.id,...(result?.error?{replyError:result.error}:{})};
 }
 // Retain acknowledgements only for registered users or current requests.
 for(const uid of Object.keys(acks))if(!r.users.some(u=>u.key===uid)&&!inbox?.[uid])delete acks[uid];
}
async function create(){
 const a=await identity('host');
 for(let i=0;i<5;i++){
  const room=String(10000000+(crypto.getRandomValues(new Uint32Array(1))[0]%90000000));
  const r=newSession(a.uid,room);
  try{
   const written=await db(a,'rooms/'+room,'PUT',{owner:a.uid,core:buildCore(r)},{'if-match':'null_etag'});
   if(written.conflict)continue;
   return {created:true,room,key:a.uid};
  }catch(e){if(e.status===401||e.status===403)throw Error('Не удалось создать цех. Проверьте UID ведущего в правилах Firebase.');throw e}
 }
 throw Error('Не удалось выбрать код цеха');
}
async function hostCall(room,act,extra){
 const a=await identity('host'),base='rooms/'+room;
 // All mailbox and presence writes are independent of /core.
 for(let attempt=0;attempt<5;attempt++){
  const [core,inbox,presence]=await Promise.all([db(a,base+'/core','GET',undefined,{'X-Firebase-ETag':'true'}),db(a,base+'/inbox'),db(a,base+'/presence')]);
  if(!core.value?.private||core.value.meta.until<=Date.now())return {expired:true};
  let r=normalize(core.value.private),acks=core.value.acks||{};
  if(r.owner!==a.uid)throw Error('У вас нет прав ведущего этого цеха');
  const now=Date.now(),headers=core.etag?{'if-match':core.etag}:{};
  if(act==='end'){await db(a,base,'DELETE');return {ended:true}}
  if(act==='reset'){
   // Prevent previously acknowledged commands from running again.
   r=newSession(a.uid,room,r.until);
   acks={};
   for(const [uid,req] of Object.entries(inbox.value||{}))if(req?.id)acks[uid]={ack:req.id};
  }else applyMailbox(r,acks,inbox.value,presence.value,now);
  const x=Engine.processRoom(r,{act,key:a.uid,...extra},now);
  if(x.error)return x;
  const committed=await db(a,base+'/core','PUT',buildCore(r,acks,now),headers);
  if(committed.conflict){await sleep(80+attempt*80);continue}
  return {...x,until:r.until};
 }
 throw Error('Цех занят. Повторите команду.');
}
let heartbeat=0;
async function guestCall(room,act,extra){
 const a=await identity('guest'),base='rooms/'+room,core=base+'/core';
 async function snapshot(){
  const [meta,v]=await Promise.all([db(a,core+'/meta'),db(a,core+'/views/'+a.uid)]);
  const m=meta.value;
  if(!m||m.until<=Date.now())return {expired:true};
  if(Date.now()-m.seen>20000)throw Error('Ведущий не в сети. Дождитесь открытия его панели.');
  return v.value?{...v.value,locked:m.locked}:{join:true,locked:m.locked};
 }
 let v=await snapshot();
 if(v.expired||v.blocked)return v;
 if(!v.join&&Date.now()-heartbeat>9000){heartbeat=Date.now();db(a,base+'/presence/'+a.uid,'PUT',{'.sv':'timestamp'}).catch(()=>{})}
 if(act==='poll')return v;
 if(v.join&&act!=='join')return v;
 if(act==='join'&&v.locked)return {error:'Вход закрыт'};
 const req={id:id(),act,at:{'.sv':'timestamp'}};
 if(act==='join'){req.name=String(extra.name||'').trim().replace(/\s+/g,' ');if(!req.name||req.name.length>20)return {error:'Введите имя до 20 символов'}}
 else if(act!=='read')req.value=extra.value;
 try{await db(a,base+'/inbox/'+a.uid,'PUT',req)}catch(e){
  if(e.status===401||e.status===403){let current=await snapshot();if(current.blocked||current.expired)return current;if(current.locked&&current.join)return {error:'Вход закрыт'}}
  throw e;
 }
 // Acknowledgements are written together with the authoritative state.
 for(let i=0;i<14;i++){
  await sleep(i===0?550:800);
  v=await snapshot();
  if(v.expired||v.blocked)return v;
  if(v.ack===req.id){if(v.replyError)return {error:v.replyError};return v}
 }
 throw Error('Ведущий ещё не обработал команду. Проверьте связь.');
}
async function call(admin,room,act,extra={}){
 if(act==='create')return create();
 if(!checkRoom(room))return {expired:true};
 if(admin){
  const run=()=>hostCall(room,act,extra);
  if(navigator.locks?.request)return navigator.locks.request('strazh-host-'+room,run);
  return run();
 }
 return guestCall(room,act,extra);
}
return {configured,signIn,signOut,saved,call,buildCore,applyMailbox,newSession,normalize};
})();
