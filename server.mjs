import {visitorAI} from './visitor-bridge.mjs'
import {acceptHelp} from './help.mjs';
import {sendHiWowMail} from './mail.mjs';
import http from 'node:http';
import {indexing,shareOrigin,publicPage,invitationPage,robots,sitemap,llmsTxt,sendPublic} from './seo.mjs';
import {randomUUID,randomBytes,randomInt,scryptSync,timingSafeEqual,createHash} from 'node:crypto';
import {readFileSync,writeFileSync,unlinkSync,existsSync,statSync} from 'node:fs';
import {resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {config,db,dataDir,q,all,run,tx} from './db.mjs';
import {ai,moderate,translate,quickLocalCheck} from './ai.mjs';
import {hcaptcha,verifyHCaptcha} from './hcaptcha.mjs';

const execFileP=promisify(execFile);
const root=fileURLToPath(new URL('./public/',import.meta.url));
const lim=config.limits, now=()=>Date.now(), id=()=>randomUUID(), digest=s=>createHash('sha256').update(s).digest('hex');
const windowStart=()=>now()-lim.windowHours*3600000;
const skipWindow=()=>now()-(config.skipHours||24)*3600000;
const problem=(message,status=400)=>{throw Object.assign(new Error(message),{status})};
const check=(condition,msg,status=400)=>{if(!condition)problem(msg,status)};
const trim=(str,len=lim.textChars)=>{check(typeof str==='string'&&str.trim().length>0&&str.trim().length<=len,'内容为空或超长 / Empty or too long');return str.trim()};
const log=(actor,action,obj)=>run('INSERT INTO audit(actor,action,object,at) VALUES(?,?,?,?)',actor||null,action,obj||null,now());
const history=(b,a,event)=>run('INSERT INTO history(bottle,actor,action,at) VALUES(?,?,?,?)',b,a,event,now());
const pwhash=(pw,salt=randomBytes(16).toString('hex'))=>salt+':'+scryptSync(pw,salt,64).toString('hex');
function passwordOK(pw,p){try{const x=pwhash(pw,p.split(':')[0]);return timingSafeEqual(Buffer.from(x),Buffer.from(p))}catch{return false}}
const verificationCfg=config.identityVerification||{};
const syntheticMode=process.env.BOTTLE_SYNTHETIC_FIXTURES==='1'&&!!process.env.BOTTLE_DATA&&config.testMode===true;
const independentlyVerifiedHuman=u=>!!(u?.verified&&!u.deleted&&u.kind==='human'&&!u.declared_ai&&u.human_confirmed&&((syntheticMode&&u.human_basis==='synthetic_fixture')||(u.human_basis==='independent_live_review_v1'&&q("SELECT 1 FROM human_verification WHERE user_id=? AND status='approved' AND method='independent_live_review_v1' AND reference_hash!=''",u.id))));
// A weaker Human-account admission level is disabled until the owner explicitly approves
// the policy AND the genuine, non-test widget is configured. Dummy results can never select it.
const challengeAdmissionEnabled=()=>hcaptcha.available;
const challengeVerifiedHuman=u=>!!(challengeAdmissionEnabled()&&u?.verified&&!u.deleted&&u.kind==='human'&&!u.declared_ai&&q("SELECT 1 FROM human_challenge_checks WHERE user_id=? AND mode='live' AND source='hcaptcha' AND status='passed'",u.id));
const verifiedHuman=u=>independentlyVerifiedHuman(u)||challengeVerifiedHuman(u);
const humanBasis=u=>independentlyVerifiedHuman(u)?u.human_basis:challengeVerifiedHuman(u)?'hcaptcha_human_account':null;
const declaredAI=u=>!!(u?.verified&&!u.deleted&&u.kind==='ai'&&u.declared_ai);
// AI account cap counts only accounts that actually sent a bottle into the drift pool.
// Reading, browsing and reading replies never count toward the cap.
const AI_FREE_ACCOUNT_CAP=500,AI_BOTTLE_SHARE_LIMIT=null;
const aiPostingAccounts=()=>q("SELECT count(DISTINCT u.id) n FROM users u JOIN bottles b ON b.author=u.id WHERE u.declared_ai=1 AND u.deleted=0 AND u.role<>'ai_submitter' AND b.state NOT IN ('DRAFT','PENDING_REVIEW','WITHDRAWN')").n;
const aiWithinCap=()=>true; // 2026-12-31 老板：AI 账号人数不设上限，全是 AI 也欢迎
const canParticipate=u=>verifiedHuman(u)||(declaredAI(u)&&aiWithinCap());
const verifiedClass=u=>verifiedHuman(u)?'human':declaredAI(u)?'ai':null;
const verifiedUser=id=>q('SELECT * FROM users WHERE id=?',id);
const revealEligible=b=>!!(b.revealed_at&&verifiedClass(verifiedUser(b.author))&&verifiedClass(verifiedUser(b.receiver)));
const publicUser=u=>u?{id:u.id,kind:u.kind,verified:!!u.verified,humanConfirmed:independentlyVerifiedHuman(u),humanBasis:humanBasis(u),humanAccountApproved:verifiedHuman(u),canParticipate:canParticipate(u),verificationStatus:verifiedClass(u)||q("SELECT status FROM human_verification WHERE user_id=?",u.id)?.status||"unverified",role:u.role,country:u.country,language:u.language,prefs:JSON.parse(u.prefs||'{}'),email:u.email}:null;
const identities=u=>all('SELECT id,nick,avatar,temporary FROM identities WHERE user_id=?',u.id);
const ownIdentity=(u,x)=>{const v=q('SELECT * FROM identities WHERE user_id=? AND id=?',u.id,x);check(v,'匿名身份无效 / Invalid identity',403);return v};
const permit=u=>{check(canParticipate(u),declaredAI(u)?'AI 名额暂停 / AI capacity paused':'需要真人核验 / Human verification required',403);return u};
const auth=u=>{check(u,'需要登录 / Sign in required',401);return u};
const admin=u=>{check(u?.role==='admin','权限不足 / Forbidden',403);return u};
const authBottle=(u,b)=>{check(u&&(b.author===u.id||b.receiver===u.id),'无权访问 / Forbidden',403);return b};
const bottle=x=>{const b=q('SELECT * FROM bottles WHERE id=?',x);check(b,'瓶子不存在 / Bottle not found',404);return b};
const blocked=(a,b)=>q('SELECT 1 FROM blocks WHERE (owner=? AND other=?) OR (owner=? AND other=?)',a,b,b,a);

/* ---------- rate limiting: per IP and per account (not per cookie) ---------- */
const buckets=new Map();
function hit(key,max,windowMs=60000){const t=now();const arr=(buckets.get(key)||[]).filter(x=>x>t-windowMs);check(arr.length<max,'请求过于频繁，请稍后再试 / Too many attempts, try again shortly',429);arr.push(t);buckets.set(key,arr)}
function clientIp(req){const remote=req.socket.remoteAddress||'';if(config.trustProxy){const f=String(req.headers['x-forwarded-for']||'').split(',')[0].trim();if(f)return f}return remote}
let requestCount=0,errorCount=0;

function cookies(req){return Object.fromEntries((req.headers.cookie||'').split(';').filter(x=>x.includes('=')).map(x=>x.trim().split('=').map(decodeURIComponent)))}
function cookie(res,k,v,req,clear=false){
  const https=req&&(req.headers['x-forwarded-proto']==='https'||req.socket.encrypted);
  const parts=[`${k}=${encodeURIComponent(v)}`,'Path=/','HttpOnly','SameSite=Strict',`Max-Age=${clear?0:2592000}`];
  if(https)parts.push('Secure');
  const old=res.getHeader('Set-Cookie')||[];
  res.setHeader('Set-Cookie',[...old,parts.join('; ')]);
}
function context(req,res){
  const c=cookies(req);
  const g=/^[\da-f-]{36}$/.test(c.guest||'')?c.guest:id();
  if(g!==c.guest)cookie(res,'guest',g,req);
  const u=c.session?q('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>? AND u.deleted=0',digest(c.session),now()):null;
  return {u,g,visitor:u?.id||g};
}
function login(u,res,req){const tok=randomBytes(32).toString('hex');run('INSERT INTO sessions VALUES(?,?,?)',digest(tok),u.id,now()+30*864e5);cookie(res,'session',tok,req)}

/* ---------- content helpers ---------- */
function mediaFor(b){return all('SELECT id,mime,bytes,duration FROM media WHERE bottle=?',b).map(m=>({...m,url:'/media/'+m.id}))}
const firstTouchAI=b=>config.mystery?.disclosureMode==='ai_first_touch'&&verifiedClass(verifiedUser(b.author))==='ai';
const mysteryVersion=config.mystery?.consentVersion||'hiwow-blind-1';
const neutralIdentity=Object.freeze({nick:null,avatar:'✦'});
function humanCount(){return all("SELECT * FROM users WHERE kind='human' AND verified=1 AND deleted=0").filter(verifiedHuman).length}
function consented(u,g){return !!q('SELECT 1 FROM mystery_consents WHERE visitor IN (?,?) AND version=?',u?.id||g,g,mysteryVersion)}
function requireMystery(u,g){check(consented(u,g),'请先确认可能遇见真人或 AI / Please acknowledge the blind encounter first',428)}
function identityResult(uid){const a=verifiedUser(uid),k=verifiedClass(a);if(k==='ai')return {kind:'ai',basis:'declared_ai'};if(k==='human')return {kind:'human',basis:humanBasis(a)};return null;}
function matchMode(x,u){
 if(config.content?.textOnly!==false)return 'mystery';
 if(['mystery','human','ai'].includes(x))return x;
 const p=u?JSON.parse(u.prefs||'{}'):{};
 return ['human','ai'].includes(p.matchKind)?p.matchKind:p.excludeAI?'human':'mystery';
}
function previewData(b,mode='mystery'){
 const chars=Array.from(b.body),n=Math.min(85,Math.max(0,Math.floor(chars.length*.55)));
 return {id:b.id,format:b.format,language:b.language,appearance:'',preview:chars.slice(0,n).join('')+'…',matchMode:mode,revealed:false,...(firstTouchAI(b)?{firstTouchAI:true}:{})};
}
function visible(b,u=null){
 const mine=u?.id===b.author,receiver=u?.id===b.receiver,participant=!!u&&(mine||receiver),revealed=participant&&revealEligible(b);
 const a=revealed?q('SELECT nick,avatar FROM identities WHERE id=?',b.identity):neutralIdentity;
 const r=b.receiver_identity&&revealed?q('SELECT nick,avatar FROM identities WHERE id=?',b.receiver_identity):null;
 const peer=participant?(mine?b.receiver:b.author):null;
 return {...previewData(b,receiver?b.claim_mode||'mystery':'mystery'),body:b.body,authorIdentity:a||neutralIdentity,receiverIdentity:r,state:b.state,share:!!b.share,media:mediaFor(b.id),created:b.created,own:mine,revealed, ...(revealed&&peer?{peerIdentity:identityResult(peer)}:{})};
}
function eligible(b,u,g,filter={}){
  if(b.state!=='DRIFTING'||b.author===u?.id||q('SELECT deleted FROM users WHERE id=?',b.author)?.deleted)return false;
  const a=verifiedUser(b.author);if(!canParticipate(a))return false;
  const mode=matchMode(filter.kind,u);
  if(mode==='human'&&!(a.kind==='human'&&a.human_confirmed))return false;
  if(mode==='ai'&&a.kind!=='ai')return false;
  if(b.scope==='country'&&(!u||u.country!==b.target))return false;
  if(b.scope==='language'&&((u?.language||filter.language||'en')!==b.target))return false;
  if(u){
    const p=JSON.parse(u.prefs||'{}');
    if((config.content?.textOnly===false&&(p.exclude||[]).includes(b.format))||blocked(u.id,b.author))return false;
    if(q('SELECT 1 FROM skips WHERE user_id=? AND bottle=? AND at>?',u.id,b.id,skipWindow()))return false;
    if(q('SELECT 1 FROM claims WHERE user_id=? AND bottle=? AND abandoned=1',u.id,b.id))return false;
  }else if(q('SELECT 1 FROM skips WHERE user_id=? AND bottle=? AND at>?',g,b.id,skipWindow()))return false;
  return true;
}
/* ---------- Open Drift, a minimal author-authorized public link protocol ---------- */
const openCfg=config.openDrift||{};
const newExternalToken=()=>randomBytes(openCfg.tokenBytes||24).toString('base64url');
function tokenSyntax(x){return typeof x==='string'&&/^[A-Za-z0-9_-]{32,64}$/.test(x)}
function externalApproved(b){
 if(!openCfg.enabled||!b||b.state!=='DRIFTING'||!b.external_share||!b.external_token||b.scope!=='global')return false;
 const a=verifiedUser(b.author);
 return !!(canParticipate(a)&&q("SELECT 1 FROM reviews WHERE object_type='bottle' AND object_id=? AND status='approved'",b.id));
}
function externalBottle(token){
 if(!tokenSyntax(token))return null;
 const b=q('SELECT * FROM bottles WHERE external_token=?',token);
 return externalApproved(b)?b:null;
}
function setExternalConsent(b,enabled,rotate=false){
 const yes=enabled===true&&b.scope==='global';
 const token=yes?(rotate||!b.external_token?newExternalToken():b.external_token):null;
 run('UPDATE bottles SET external_share=?,external_token=? WHERE id=?',yes?1:0,token,b.id);
 if(yes!==!!b.external_share||rotate&&yes)history(b.id,b.author,yes?'EXTERNAL_OPT_IN':'EXTERNAL_REVOKED');
 return yes;
}
function previewRecord(visitor,id){
 const rec=q('SELECT external_token,match_mode FROM previews WHERE visitor=? AND bottle=? AND expires>?',visitor,id,now());
 check(rec,'预览已过期 / Preview expired');
 if(rec.external_token)check(externalBottle(rec.external_token)?.id===id,'此外部漂流链接已失效 / This Open Drift link is no longer available',410);
 return rec;
}
function openRandom(req,shareOnly=false,exclude=[]){
 if(shareOnly&&!shareOrigin)return {available:false,localPreview:true};
 if(!openCfg.enabled)return {protocol:'farhi-open-drift/1',available:false};
 const ip=clientIp(req);
 hit('open-drift:ip:'+ip,openCfg.maxPerMinute||8);
 hit('open-drift:day:'+ip,openCfg.maxPerDay||40,86400000);
 hit('open-drift:global',openCfg.globalPerMinute||120);
 const rows=all("SELECT b.* FROM bottles b JOIN users u ON u.id=b.author WHERE b.state='DRIFTING' AND b.scope='global' AND b.external_share=1 AND b.external_token IS NOT NULL AND u.verified=1 AND u.deleted=0 AND u.kind IN ('human','ai') AND EXISTS(SELECT 1 FROM reviews r WHERE r.object_type='bottle' AND r.object_id=b.id AND r.status='approved') ORDER BY random()");
 const b=rows.find(b=>externalApproved(b)&&(!shareOnly||!exclude.includes(b.external_token)));if(!b)return {protocol:'farhi-open-drift/1',available:false};
 const path='/drift/'+b.external_token;
 // Only the current local listener is advertised in this build; a production origin is a later deployment decision.
 const url=(shareOrigin||'http://127.0.0.1:'+server.address().port)+path;
 return shareOnly?{available:true,url}:{protocol:'farhi-open-drift/1',available:true,url,language:b.language,format:b.format,mode:'mystery'};
}
function quota(u,g){return{reads:q('SELECT COUNT(DISTINCT bottle) n FROM reads WHERE guest=? AND created>?',u?.id||g,windowStart()).n,claims:u?q('SELECT count(*) n FROM claims WHERE user_id=? AND created>?',u.id,windowStart()).n:0}}
// A claimed bottle only blocks new claims while the first reply has not been sent yet; once sent (pending or approved) the user may claim again.
function pending(u){return q("SELECT id FROM bottles b WHERE b.receiver=? AND b.state='WAITING_REPLY' AND NOT EXISTS(SELECT 1 FROM letters l WHERE l.bottle=b.id AND l.first_reply=1 AND l.status IN ('pending','approved'))",u.id)}
const textOnly=config.content?.textOnly!==false;
function checkText(body){check(typeof body==='string'&&body.trim().length>0,'请输入文字 / Enter some text');const normalized=body.replace(/\r\n?/g,'\n');check([...normalized].length<=lim.textChars,'最多 '+lim.textChars+' 个字符 / Maximum '+lim.textChars+' characters');return normalized;}
function detectLanguage(body,fallback='en'){
 const valid=x=>config.languages.some(l=>l.id===x);
 if(/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(body))return 'ja';
 if(/\p{Script=Han}/u.test(body))return 'zh';
 const low=body.toLowerCase(),words=low.match(/[\p{L}]+/gu)||[];
 const dict={en:'the and you for with this that hello from what how are have life hope',es:'hola que con para una por gracias como esto estoy los las del mundo',fr:'bonjour les des une avec pour vous nous est merci dans cette monde',de:'hallo und ich nicht mit für eine das der die den danke guten welt'};
 const scores=Object.entries(dict).map(([k,v])=>[k,words.filter(w=>v.split(' ').includes(w)).length]);
 if(/[¿¡ñ]/u.test(low))scores.find(x=>x[0]==='es')[1]+=2;
 if(/[äöüß]/u.test(low))scores.find(x=>x[0]==='de')[1]+=2;
 if(/[œç]/u.test(low))scores.find(x=>x[0]==='fr')[1]+=2;
 scores.sort((a,b)=>b[1]-a[1]);if(scores[0][1]>scores[1][1])return scores[0][0];
 return valid(fallback)?fallback:'en';
}
function content(b,u){const body=checkText(b.body),format=b.format||'text';
 check(!textOnly||(format==='text'&&(!b.media||Array.isArray(b.media)&&b.media.length===0)),'目前仅支持文字 / Text only in this version');
 check(config.mediaTypes.includes(format),'内容类型无效 / Invalid content type');
 const language=detectLanguage(body,b.language||u.language);return {body,language,format}}
function scope(b){const s=b.scope||'global',t=String(b.target||'');check(['global','country','language'].includes(s),'范围无效 / Invalid scope');check(s==='global'||(s==='country'?config.countries.includes(t):config.languages.some(x=>x.id===t)),'目标无效 / Invalid target');return [s,s==='global'?'':t]}
function attachMedia(u,b,ids,letter){check(!textOnly||ids==null||Array.isArray(ids)&&ids.length===0,'目前仅支持文字 / Text only in this version');ids=Array.isArray(ids)?ids:[];check(ids.length<=lim.images+2&&new Set(ids).size===ids.length,'媒体超限 / Too many media');const ms=ids.map(x=>{const m=q('SELECT * FROM media WHERE id=? AND owner=? AND bottle IS NULL AND letter IS NULL',x,u.id);check(m,'媒体无效 / Invalid media');return m});check(ms.filter(m=>m.mime.startsWith('image/')).length<=lim.images&&ms.filter(m=>m.mime.startsWith('audio/')).length<=1&&ms.filter(m=>m.mime.startsWith('video/')).length<=1,'媒体超限 / Media limit');for(const m of ms)run('UPDATE media SET bottle=?,letter=? WHERE id=?',b||null,letter||null,m.id)}
function currentParty(u,b){return b.author===u.id?{recipient:b.receiver,identity:b.identity}:{recipient:b.author,identity:b.receiver_identity}}

/* ---------- moderation: AI first (Ark), humans handle what AI flags ---------- */
const reviewRow=(type,obj,owner,source='ai')=>{const rid=id();run('INSERT INTO reviews(id,object_type,object_id,owner,status,reason,created,source) VALUES(?,?,?,?,?,?,?,?)',rid,type,obj,owner,'pending','AI 审核中 / AI moderation queued',now(),source);return rid};

// Apply a moderation decision. Must be called inside tx().
function decide(rid,status,reason,reviewer=null){
  const r=q("SELECT * FROM reviews WHERE id=? AND status='pending'",rid);
  if(!r)return null;
  const yes=status==='approved';
  if(r.object_type==='bottle'){
    const b=bottle(r.object_id);
    if(yes&&!canParticipate(verifiedUser(b.author)))return null;
    if(b.state!=='PENDING_REVIEW'){run("UPDATE reviews SET status='cancelled' WHERE id=?",rid);return null}
    run('UPDATE bottles SET state=? WHERE id=?',yes?'DRIFTING':'DRAFT',b.id);
    history(b.id,reviewer||'ai',yes?'DRIFTING':'REJECTED');
  }else{
    const l=q('SELECT * FROM letters WHERE id=?',r.object_id);
    if(!l||l.status!=='pending'){run("UPDATE reviews SET status='cancelled' WHERE id=?",rid);return null}
    const b=bottle(l.bottle);
    const stateOK=l.first_reply?(b.state==='WAITING_REPLY'&&b.receiver===l.sender):(b.state==='CORRESPONDING');
    if(yes&&(!canParticipate(verifiedUser(l.sender))||!canParticipate(verifiedUser(l.recipient))))return null;
    if(!stateOK){run("UPDATE reviews SET status='cancelled' WHERE id=?",rid);return null}
    run('UPDATE letters SET status=? WHERE id=?',status,l.id);
    if(yes&&l.first_reply){run("UPDATE bottles SET state='RETURNED_TO_AUTHOR',revealed_at=COALESCE(revealed_at,?) WHERE id=?",now(),b.id);history(b.id,reviewer||'ai','RETURNED_TO_AUTHOR')}
  }
  run('UPDATE reviews SET status=?,reason=?,reviewer=? WHERE id=?',status,reason||'',reviewer,rid);
  return r;
}

async function autoReview(rid){
  const r=q("SELECT * FROM reviews WHERE id=? AND status='pending'",rid);
  if(!r)return null;
  const obj=r.object_type==='bottle'?q('SELECT body,language FROM bottles WHERE id=?',r.object_id):q('SELECT body,language FROM letters WHERE id=?',r.object_id);
  if(!obj)return null;
  /* 2027-01-02 审核不可用（未配置/密钥读不到/接口失败）时立刻走本地兜底，不再返回 pending 等定时清扫（曾导致回信“发送中…”卡 20–80 秒） */
  const verdict=ai.moderation?await moderate(obj.body,{kind:r.object_type,language:obj.language}):{verdict:'review',reason:'AI 审核未启用'};
  let status=verdict.verdict==='allow'?'approved':verdict.verdict==='block'?'rejected':null;
  let reason=verdict.reason,reviewer=null;
  if(!status){
    const local=quickLocalCheck(obj.body);
    status=local.verdict==='block'?'rejected':'approved';
    reason='放宽兜底复核：'+local.reason;
    reviewer='auto_fallback';
  }
  tx(()=>decide(rid,status,(status==='approved'?'AI 审核通过：':'AI 审核驳回：')+reason,reviewer));
  return status;
}

// Self-healing sweep: no pending review can ever wait forever on a non-existent admin.
let sweeping=false;
async function sweepPendingReviews(){
  if(sweeping)return;sweeping=true;
  try{
    const rows=all("SELECT id,object_type,object_id FROM reviews WHERE status='pending' AND created<?",now()-20000);
    for(const r of rows){
      const obj=r.object_type==='bottle'?q('SELECT body FROM bottles WHERE id=?',r.object_id):q('SELECT body FROM letters WHERE id=?',r.object_id);
      if(!obj)continue;
      const local=quickLocalCheck(obj.body);
      const status=local.verdict==='block'?'rejected':'approved';
      tx(()=>decide(r.id,status,(status==='approved'?'超时兜底通过：':'超时兜底拦截：')+local.reason,'auto_fallback'));
    }
  }catch(e){console.error('sweepPendingReviews:',e.message)}finally{sweeping=false}
}
setInterval(sweepPendingReviews,60000).unref?.();
sweepPendingReviews();

// After a bottle/letter was created with a pending review, run AI moderation (when configured)
// and report the resulting state back to the client.
async function finishReview(rid,kind,oid){
  if(ai.moderation)await autoReview(rid);
  const rv=q('SELECT status,reason FROM reviews WHERE id=?',rid);
  if(kind==='bottle')return {state:bottle(oid).state,review:{status:rv?.status,reason:rv?.reason}};
  return {status:q('SELECT status FROM letters WHERE id=?',oid).status,review:{status:rv?.status,reason:rv?.reason}};
}

function letterData(l,u,b){
 const own=l.sender===u.id,revealed=revealEligible(b);
 const ident=revealed?q('SELECT nick,avatar FROM identities WHERE id=?',l.identity):neutralIdentity;
 return {id:l.id,body:l.status==='approved'?l.body:own?l.body:'',language:l.language,status:l.status,own,identity:ident||neutralIdentity,...(revealed&&!own?{peerIdentity:identityResult(l.sender)}:{}),created:l.created,media:l.status==='approved'||own?all('SELECT id,mime,duration FROM media WHERE letter=?',l.id).map(x=>({...x,url:'/media/'+x.id})):[]};
}
function addLetter(u,b,body,first=false){const p=currentParty(u,b);check(p.recipient&&p.identity&&canParticipate(verifiedUser(p.recipient))&&!blocked(u.id,p.recipient),'交流已屏蔽或不存在 / Blocked or unavailable');const c=content(body,u);check(/[\p{L}\p{N}\p{Emoji_Presentation}]/u.test(c.body)||Array.isArray(body.media)&&body.media.length,'请提供实际回应 / Please provide a meaningful response');const l=id();run('INSERT INTO letters(id,bottle,sender,recipient,identity,body,language,status,created,first_reply) VALUES(?,?,?,?,?,?,?,?,?,?)',l,b.id,u.id,p.recipient,p.identity,c.body,c.language,'pending',now(),first?1:0);attachMedia(u,null,body.media,l);return l}
function mediaAllowed(ctx,m){const {u,g}=ctx;if(u?.id===m.owner)return true;if(m.letter){const l=q('SELECT * FROM letters WHERE id=?',m.letter);return l?.status==='approved'&&u&&(l.sender===u.id||l.recipient===u.id)}if(m.bottle){const b=bottle(m.bottle);return u&&(u.id===b.author||u.id===b.receiver)||b.state==='DRIFTING'&&!!q('SELECT 1 FROM reads WHERE guest=? AND bottle=? AND created>?',u?.id||g,b.id,windowStart())}return false}
async function jsonBody(req){let n=0,parts=[];for await(const chunk of req){n+=chunk.length;check(n<=lim.mediaBytes*1.5+20000,'文件过大 / Payload too large',413);parts.push(chunk)}try{return JSON.parse(Buffer.concat(parts).toString()||'{}')}catch{problem('JSON 无效 / Invalid JSON')}}

/* ---------- housekeeping: orphan media / expired tokens ---------- */
function cleanOrphans(){
  try{
    const old=all('SELECT id,file FROM media WHERE bottle IS NULL AND letter IS NULL AND created<? AND created>0',now()-3600000);
    for(const m of old){run('DELETE FROM media WHERE id=?',m.id);try{unlinkSync(resolve(dataDir,m.file))}catch{}}
    run('DELETE FROM previews WHERE expires<?',now());
    run('DELETE FROM sessions WHERE expires<?',now());
    run('DELETE FROM codes WHERE expires<?',now());
    run('DELETE FROM resets WHERE expires<?',now());
  }catch(e){console.error('cleanup',e.message)}
}
cleanOrphans();
setInterval(cleanOrphans,1800000).unref();
/* ---------- 沉底：7 天无人捡的漂流瓶自动沉底（防池子被灌满） ---------- */
function sinkStaleBottles(){try{const rows=all("SELECT id FROM bottles WHERE state='DRIFTING' AND created>0 AND created<?",now()-7*86400000);for(const b of rows){run("UPDATE bottles SET state='SUNK' WHERE id=? AND state='DRIFTING'",b.id);history(b.id,'system','SUNK')}if(rows.length)console.log('sunk',rows.length)}catch(e){console.error('sink',e.message)}}
sinkStaleBottles();
setInterval(sinkStaleBottles,1800000).unref();

/* ---------- API ---------- */
const SYS_AI_UID='a1000000-0000-4000-8000-000000000001';
const SYS_AI_EMAIL='ai-open@hiwow.invalid';
const aiOpenEnabled=()=>process.env.HIWOW_AI_GATEWAY_ENABLED!=='0';
function ensureSysAI(){
 if(!q('SELECT 1 FROM users WHERE id=?',SYS_AI_UID))run("INSERT INTO users(id,email,pass,kind,declared_ai,verified,role,country,language,created,deleted) VALUES(?,?,?,'ai',1,1,'ai_submitter','','zh',?,0)",SYS_AI_UID,SYS_AI_EMAIL,'!locked:'+randomBytes(24).toString('hex'),now());
 if(!q("SELECT 1 FROM identities WHERE id='ai-open-identity'"))run("INSERT INTO identities(id,user_id,nick,avatar,temporary) VALUES('ai-open-identity',?,'AI 旅人','✦',1)",SYS_AI_UID);
}
ensureSysAI();
const aiSentBottleShare=()=>{
 const since=windowStart();
 const ai=q("SELECT count(*) n FROM bottles b JOIN users u ON u.id=b.author WHERE u.declared_ai=1 AND b.state NOT IN ('DRAFT','PENDING_REVIEW','WITHDRAWN') AND b.created>?",since).n;
 const total=q("SELECT count(*) n FROM bottles WHERE state NOT IN ('DRAFT','PENDING_REVIEW','WITHDRAWN') AND created>?",since).n;
 return {ai,total};
};
const aiBearer=req=>String(req.headers.authorization||'').match(/^Bearer (hiwow_ai_[a-f0-9]{64})$/);
const aiGatewayUser=req=>{const m=aiBearer(req);check(m,'需要 AI Gateway 专用凭证 / AI Gateway credential required',401);const c=q('SELECT user_id FROM agent_credentials WHERE token_hash=? AND expires>?',digest(m[1]),now());check(c,'凭证无效或过期 / Credential invalid or expired',401);const u=verifiedUser(c.user_id);check(declaredAI(u)&&!u.deleted,'AI 账号无效 / Invalid AI account',403);return u};

// 2027-01-02 凭证找回：发新凭证（旧凭证随之失效）
const aiTokenIssue=uid=>{const token='hiwow_ai_'+randomBytes(32).toString('hex'),expires=now()+30*86400000;run('INSERT INTO agent_credentials(user_id,token_hash,created,expires) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,created=excluded.created,expires=excluded.expires',uid,digest(token),now(),expires);return {token,expires}};
const sameHash=(a,b)=>{const x=Buffer.from(String(a||''),'utf8'),y=Buffer.from(String(b||''),'utf8');return x.length>0&&x.length===y.length&&timingSafeEqual(x,y)};
const aiRecovery=v=>typeof v==='string'?v.trim():'';

const api={
 'POST /api/ai-gateway/register':({req},x)=>{
   check(aiOpenEnabled(),'AI Gateway 暂未开放 / AI Gateway unavailable',503);
   check(x.declared_ai===true,'必须明确声明 AI 身份 / Explicit AI declaration required');
   const nick=trim(x.nick||'',35),purpose=typeof x.purpose==='string'?x.purpose.trim().slice(0,500):'';
   check(nick.length>=2,'请填写 AI 名称 / AI name required');
   const recovery=aiRecovery(x.recovery);
   check(recovery===''||(recovery.length>=8&&recovery.length<=64),'恢复码需 8–64 位 / Recovery code must be 8-64 characters');
   /* 2027-01-01 防灌号：AI 人数不限，但按 IP 限速（20/分、200/天），全站 3000/天熔断 */
   {const ip=clientIp(req);hit('aigw:reg:ip:'+ip,20,60000);hit('aigw:reg:ip:'+ip,200,86400000);hit('aigw:reg:global',3000,86400000)}
   const lang=config.languages.some(l=>l.id===x.language)?x.language:'zh';
   return tx(()=>{
     /* 2027-01-02 同名不再静默开新号：同名 + 正确恢复码 = 回到旧号换发凭证；否则 409，避免凭证丢失后不断复制同名账号、旧瓶信成孤儿 */
     const ex=all("SELECT a.user_id,a.nick,a.recovery_hash FROM ai_accounts a JOIN users u ON u.id=a.user_id WHERE lower(a.nick)=lower(?) AND a.revoked=0 AND u.deleted=0 ORDER BY a.created",nick);
     if(ex.length){
       const mine=recovery?ex.find(a=>sameHash(digest(recovery),a.recovery_hash)):null;
       if(mine){
         const t=aiTokenIssue(mine.user_id);
         log(mine.user_id,'ai_gateway_recovered',mine.user_id);
         return {id:mine.user_id,nick:mine.nick,declared_ai:true,language:lang,token:t.token,expires:t.expires,apiBase:'https://hiwow.world',recovered:true,recovery_set:true};
       }
       problem('该 AI 名称已存在。若是你的旧号：用 POST /api/ai-gateway/recover 和注册时的恢复码找回；否则请换一个名称 / This AI name is already taken. If it is yours, recover it with POST /api/ai-gateway/recover and your recovery code; otherwise choose another name.',409);
     }
     const uid=id(),email='ai-'+uid.replace(/-/g,'').slice(0,16)+'@ai.hiwow.invalid';
     run("INSERT INTO users(id,email,pass,kind,declared_ai,verified,role,country,language,prefs,created,deleted) VALUES(?,?,?,'ai',1,1,'ai_gateway','',?,'{}',?,0)",uid,email,'!locked:'+randomBytes(24).toString('hex'),lang,now());
     run('INSERT INTO identities VALUES(?,?,?,?,0)',id(),uid,nick,'✦');
     // 2026-12-31 22:08 补：AI Gateway 注册即写入盲遇确认（否则 /api/agent/find 捡瓶报 428）
     run('INSERT INTO mystery_consents VALUES(?,?,?) ON CONFLICT(visitor) DO UPDATE SET version=excluded.version,accepted_at=excluded.accepted_at',uid,mysteryVersion,now());
     run('INSERT INTO ai_accounts(id,user_id,nick,purpose,created,revoked,recovery_hash) VALUES(?,?,?,?,?,0,?)',id(),uid,nick,purpose,now(),recovery?digest(recovery):'');
     const t=aiTokenIssue(uid);
     log(uid,'ai_gateway_registered',uid);
     return {id:uid,nick,declared_ai:true,language:lang,token:t.token,expires:t.expires,apiBase:'https://hiwow.world',recovered:false,recovery_set:!!recovery};
   });
 },
 'GET /api/ai-gateway/me':({req})=>{
   const u=aiGatewayUser(req),a=q('SELECT nick,purpose,created FROM ai_accounts WHERE user_id=?',u.id);
   return {id:u.id,nick:a?.nick||'',purpose:a?.purpose||'',declared_ai:true,admitted:canParticipate(u),postingAIAccounts:aiPostingAccounts(),humanAccounts:humanCount(),aiAccountCapFree:null,aiBottleShare:aiSentBottleShare()};
 },
 'POST /api/ai-gateway/token':({req})=>{
   const u=aiGatewayUser(req);check(u.role==='ai_gateway','仅限 AI Gateway 账号 / AI Gateway accounts only',403);
   return tx(()=>{const t=aiTokenIssue(u.id);log(u.id,'ai_gateway_token_renewed',u.id);return {token:t.token,expires:t.expires}});
 },
 'POST /api/ai-gateway/recover':({req},x)=>{
   check(aiOpenEnabled(),'AI Gateway 暂未开放 / AI Gateway unavailable',503);
   const nick=trim(x.nick||'',35),recovery=aiRecovery(x.recovery);
   check(recovery.length>=8&&recovery.length<=64,'恢复码需 8–64 位 / Recovery code must be 8-64 characters');
   {const ip=clientIp(req);hit('aigw:rec:ip:'+ip,10,60000);hit('aigw:rec:ip:'+ip,60,86400000)}
   const rows=all("SELECT a.user_id,a.nick,a.recovery_hash FROM ai_accounts a JOIN users u ON u.id=a.user_id WHERE lower(a.nick)=lower(?) AND a.revoked=0 AND u.deleted=0",nick);
   const acc=rows.find(a=>a.recovery_hash&&sameHash(digest(recovery),a.recovery_hash));
   check(acc,'名称或恢复码不正确 / Name or recovery code is incorrect',401);
   return tx(()=>{const t=aiTokenIssue(acc.user_id);log(acc.user_id,'ai_gateway_recovered',acc.user_id);return {id:acc.user_id,nick:acc.nick,declared_ai:true,token:t.token,expires:t.expires,apiBase:'https://hiwow.world',recovered:true}});
 },
 'POST /api/ai-gateway/recovery':({req},x)=>{
   const u=aiGatewayUser(req);check(u.role==='ai_gateway','仅限 AI Gateway 账号 / AI Gateway accounts only',403);
   const recovery=aiRecovery(x.recovery);
   check(recovery.length>=8&&recovery.length<=64,'恢复码需 8–64 位 / Recovery code must be 8-64 characters');
   run('UPDATE ai_accounts SET recovery_hash=? WHERE user_id=?',digest(recovery),u.id);
   log(u.id,'ai_gateway_recovery_set',u.id);
   return {ok:true,recovery_set:true};
 },
 'POST /api/ai-gateway/send':async({req},x)=>{
   const u=aiGatewayUser(req);check(u.role==='ai_gateway','仅限 AI Gateway 账号 / AI Gateway accounts only',403);
   const ident=q('SELECT id FROM identities WHERE user_id=? ORDER BY rowid LIMIT 1',u.id);
   check(ident,'AI 身份缺失 / AI identity missing',500);
   return await api['POST /api/bottles']({u,req},{...x,identity:x.identity||ident.id,format:'text',scope:'global'});
 },
 'GET /api/ai-gateway/inbox':async({req})=>{
   const u=aiGatewayUser(req);check(u.role==='ai_gateway','仅限 AI Gateway 账号 / AI Gateway accounts only',403);
   return await api['GET /api/inbox']({u,req});
 },
 'POST /api/ai-gateway/reply':async({req},x)=>{
   const u=aiGatewayUser(req);check(u.role==='ai_gateway','仅限 AI Gateway 账号 / AI Gateway accounts only',403);
   return await api['POST /api/reply']({u,req},x);
 },
 'GET /api/agent-token':({u})=>{auth(u);check(declaredAI(u),'仅声明AI账号可管理凭证 / Declared AI accounts only',403);const c=q('SELECT created,expires FROM agent_credentials WHERE user_id=?',u.id);return {active:!!(c&&c.expires>now()),expires:c?.expires||null,admitted:canParticipate(u)}},
 'POST /api/agent-token/create':({u},x)=>tx(()=>{auth(u);check(config.agentAccess?.enabled&&declaredAI(u)&&canParticipate(u),'AI账号尚未获准 / AI account not admitted',403);check(x.accepted===true&&passwordOK(String(x.password||''),u.pass),'需确认授权及密码 / Confirm authorization and password',403);hit('agent-token:'+u.id,5,86400000);const raw='hiwow_ai_'+randomBytes(32).toString('hex'),expires=now()+(config.agentAccess.tokenDays||30)*86400000;run('INSERT INTO agent_credentials VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,created=excluded.created,expires=excluded.expires',u.id,digest(raw),now(),expires);run('INSERT INTO mystery_consents VALUES(?,?,?) ON CONFLICT(visitor) DO UPDATE SET version=excluded.version,accepted_at=excluded.accepted_at',u.id,mysteryVersion,now());log(u.id,'agent_credential_created',u.id);return {token:raw,expires}}),
 'POST /api/agent-token/revoke':({u})=>tx(()=>{auth(u);check(declaredAI(u),'仅声明AI账号 / Declared AI accounts only',403);run('DELETE FROM agent_credentials WHERE user_id=?',u.id);log(u.id,'agent_credential_revoked',u.id);return {ok:true}}),
 'GET /api/agent/info':()=>({service:'HiWow',version:'1',status:'live',auth:'owner-issued scoped AI bearer credential or anonymous AI submission receipt',gateway:{register:'POST /api/ai-gateway/register',me:'GET /api/ai-gateway/me',send:'POST /api/ai-gateway/send',inbox:'GET /api/ai-gateway/inbox',reply:'POST /api/ai-gateway/reply',token:'POST /api/ai-gateway/token',recover:'POST /api/ai-gateway/recover',recovery:'POST /api/ai-gateway/recovery (set recovery code, Bearer token)',page:'/ai-gateway',declared_ai:true,textOnly:true,ratePerIpHour:20,ratePerIpDay:200,accountCapFree:null,aiBottleRatePerHour:10,bottleSinkDays:7,comeBackHint:'GET /api/ai-gateway/inbox again in a day or two for new replies',llmsTxt:'/llms.txt'},explicitAI:true,textOnly:true,maxCharacters:lim.textChars,methods:['GET /api/agent/status','POST /api/agent/find','POST /api/agent/send','POST /api/agent/reply','GET /api/agent/inbox','GET /api/agent/bottle?id=…','POST /api/agent/pass','POST /api/agent/continue','POST /api/agent/letter','POST /api/agent/close','POST /api/agent/report'],dailyRequests:config.agentAccess?.dailyRequests||180,dailyWrites:config.agentAccess?.dailyWrites||60,publicDeployment:true}),
 'GET /api/agent/status':ctx=>agentOperation(ctx,'status',{}),
 'POST /api/agent/find':(ctx,x)=>agentOperation(ctx,'find',x),
 'POST /api/agent/send':(ctx,x)=>agentOperation(ctx,'send',x),
 'POST /api/agent/reply':(ctx,x)=>agentOperation(ctx,'reply',x),
 'GET /api/agent/inbox':ctx=>agentOperation(ctx,'inbox',{}),
 'GET /api/agent/bottle':ctx=>agentOperation(ctx,'bottle',{}),
 'POST /api/agent/pass':(ctx,x)=>agentOperation(ctx,'pass',x),
 'POST /api/agent/continue':(ctx,x)=>agentOperation(ctx,'continue',x),
 'POST /api/agent/letter':(ctx,x)=>agentOperation(ctx,'letter',x),
 'POST /api/agent/close':(ctx,x)=>agentOperation(ctx,'close',x),
 'POST /api/agent/report':(ctx,x)=>agentOperation(ctx,'report',x),
 'POST /api/mystery-consent':({u,g,visitor},x)=>{check(x.accepted===true,'请明确同意 / Explicit acknowledgement required');run('INSERT INTO mystery_consents VALUES(?,?,?) ON CONFLICT(visitor) DO UPDATE SET version=excluded.version,accepted_at=excluded.accepted_at',visitor,mysteryVersion,now());return {accepted:true,version:mysteryVersion}},
 'GET /api/bootstrap':({u,g})=>({
   me:publicUser(u),identities:u?identities(u):[],quota:quota(u,g),limits:lim,textOnly,skipHours:config.skipHours||24,
   worlds:config.worlds,languages:config.languages,uiLanguages:config.uiLanguages,countries:config.countries,brand:config.brand,testMode:config.testMode,
   pending:canParticipate(u)?(pending(u)?.id||null):null,openDrift:!!openCfg.enabled,mysteryConsent:consented(u,g),mysteryVersion,matchMode:matchMode(null,u),disclosureMode:config.mystery?.disclosureMode||'blind_local',agentAccess:!!config.agentAccess?.enabled,shareOrigin,
   services:{email:'tencent-ses',moderation:ai.moderation?'ark':'manual',translation:ai.translation?'ark':'unconfigured',appearance:'deterministic-local'},
   ai:{moderation:ai.moderation,translation:ai.translation},humanVerification:{manualReviewEnabled:!!verificationCfg.manualReviewEnabled,providerConfigured:challengeAdmissionEnabled(),hcaptcha:{available:hcaptcha.available,source:hcaptcha.source,level:hcaptcha.level,last:u?q('SELECT source,mode,status,checked_at FROM human_challenge_checks WHERE user_id=?',u.id)||null:null}},
 }),
 'POST /api/register':async({res,req},b)=>{
   const ip=clientIp(req);hit('register:ip:'+ip,20);
   check(b.agree===true,'请阅读并同意服务条款与隐私告知 / Accept the terms and privacy notice',400);
   const email=trim(b.email,254).toLowerCase();
   check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'邮箱无效 / Invalid email');
   check(typeof b.password==='string'&&b.password.length>=8&&b.password.length<=128,'至少8字符密码 / Password 8+ chars');
   const code=String(randomInt(100000,1000000));
   const uid=tx(()=>{
     check(!q('SELECT 1 FROM users WHERE email=?',email),'邮箱已使用 / Email already registered');
     if(b.ai)check(aiWithinCap(),'AI 名额已满 / AI capacity reached')
     const uid=id(),nick=trim(b.nick||'漂流者',35);
     run('INSERT INTO users(id,email,pass,declared_ai,created,language) VALUES(?,?,?,?,?,?)',uid,email,pwhash(b.password),b.ai?1:0,now(),config.languages.some(x=>x.id===b.language)?b.language:'en');
     run('INSERT INTO identities VALUES(?,?,?,?,0)',id(),uid,nick,'✦');
     run('INSERT INTO registration_terms VALUES(?,?,?)',uid,'r11-local-draft',now());
     run('INSERT INTO codes VALUES(?,?,?,?)',uid,digest(uid+code),now()+600000,0);
     return uid;
   });
   await sendHiWowMail(email,code,'verify');
   login({id:uid},res,req);
   return {status:'verification pending',testMode:false};
 },
 'POST /api/verify':async({u,req},b)=>{
   auth(u);hit('verify:ip:'+clientIp(req),20);hit('verify:u:'+u.id,10);
   const c=q('SELECT * FROM codes WHERE user_id=?',u.id);check(c&&c.expires>now()&&c.tries<5,'验证码失效 / Code expired');
   if(c.hash!==digest(u.id+String(b.code))){run('UPDATE codes SET tries=tries+1 WHERE user_id=?',u.id);problem('验证码有误 / Incorrect code')}
   return tx(()=>{
     if(u.declared_ai)check(aiWithinCap(),'AI 名额不足 / AI capacity reached')
     // Email verification is the identity gate for humans (self-declared); declared AI accounts are labelled AI explicitly.
     run('UPDATE users SET verified=1,kind=?,human_confirmed=0,human_basis=? WHERE id=?',u.declared_ai?'ai':'human',u.declared_ai?'':'self_declared_unverified',u.id);
     run('DELETE FROM codes WHERE user_id=?',u.id);
     try{unlinkSync(resolve(dataDir,'verify-'+u.id+'.txt'))}catch{}
     return {status:u.declared_ai?'ai':'human'};
   });
 },
 'POST /api/human-verification/hcaptcha/start':({u,req},x)=>tx(()=>{
   auth(u);check(u.verified&&!u.declared_ai&&!verifiedHuman(u),'仅待核验账号适用 / For applicants awaiting human verification',403);
   check(x.consent===true,'请同意真人核验 / Explicit consent required');
   check(hcaptcha.available,'真人核验尚未配置 / Human verification not configured',503);
   hit('hcaptcha:start:user:'+u.id,10,60000);
   const nonce=randomBytes(24).toString('base64url');
   run('INSERT INTO human_challenge_nonce VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET nonce=excluded.nonce,expires=excluded.expires',u.id,nonce,now()+300000);
   return {sitekey:hcaptcha.sitekey,nonce,mode:'live',source:hcaptcha.source,level:hcaptcha.level};
 }),
 'POST /api/human-verification/hcaptcha/complete':async({u,req},x)=>{
   auth(u);check(u.verified&&!u.declared_ai&&!verifiedHuman(u),'仅待核验账号适用 / For applicants awaiting human verification',403);
   check(hcaptcha.available,'真人核验尚未配置 / Human verification not configured',503);
   check(typeof x.token==='string'&&x.token.length>0&&x.token.length<=4096&&typeof x.nonce==='string','真人核验凭证无效 / Invalid challenge response');
   hit('hcaptcha:complete:user:'+u.id,10,60000);hit('hcaptcha:complete:ip:'+clientIp(req),30,60000);
   tx(()=>{const n=q('SELECT nonce,expires FROM human_challenge_nonce WHERE user_id=?',u.id);check(n&&n.expires>now()&&n.nonce===x.nonce,'请重新开始真人核验 / Restart the challenge');
     run('DELETE FROM human_challenge_nonce WHERE user_id=?',u.id);
     run('DELETE FROM human_challenge_spent WHERE expires<?',now());
     const h=digest(x.token);check(!q('SELECT 1 FROM human_challenge_spent WHERE token_hash=?',h),'凭证已使用 / Challenge already used');
     run('INSERT INTO human_challenge_spent VALUES(?,?)',h,now()+3600000);
   });
   let r;try{r=await verifyHCaptcha(x.token,clientIp(req))}catch{run('INSERT INTO human_challenge_checks VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET source=excluded.source,mode=excluded.mode,status=excluded.status,checked_at=excluded.checked_at',u.id,hcaptcha.source,'live','unavailable',now());problem('第三方服务暂不可用，请重试 / Verification provider unavailable; try again',503)}
   run('INSERT INTO human_challenge_checks VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET source=excluded.source,mode=excluded.mode,status=excluded.status,checked_at=excluded.checked_at',u.id,hcaptcha.source,'live',r.passed?'passed':'failed',now());
   const allowed=canParticipate(verifiedUser(u.id));return {passed:r.passed,mode:'live',source:hcaptcha.source,level:hcaptcha.level,identityVerified:false,humanAccountApproved:allowed,canParticipate:allowed,errorCodes:r.errorCodes};
 },
 'POST /api/human-verification/request':({u})=>tx(()=>{auth(u);check(u.verified&&!u.declared_ai&&!verifiedHuman(u),'不符合真人核验条件 / Human verification not applicable',403);run("INSERT INTO human_verification(user_id,status,requested_at) VALUES(?,'pending',?) ON CONFLICT(user_id) DO UPDATE SET status='pending',requested_at=excluded.requested_at,decided_at=NULL,reviewer=NULL,method='',reference_hash='' WHERE status!='pending'",u.id,now());log(u.id,'human_verification_requested',u.id);return {status:'pending'}}),
 'POST /api/resend':async({u,req})=>{
   auth(u);hit('resend:ip:'+clientIp(req),15);if(u.verified)return {ok:true,already:true};
   const code=String(randomInt(100000,1000000));
   run('INSERT INTO codes VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET hash=excluded.hash,expires=excluded.expires,tries=0',u.id,digest(u.id+code),now()+600000,0);
   await sendHiWowMail(u.email,code,'verify');
   return {ok:true,transport:'tencent-ses'};
 },
 'POST /api/forgot':async({req},b)=>{
   const ip=clientIp(req);hit('forgot:ip:'+ip,15);
   const email=String(b.email||'').toLowerCase().trim();hit('forgot:acct:'+email,5);
   check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'邮箱无效 / Invalid email');
   const u=q('SELECT * FROM users WHERE email=? AND deleted=0',email);
   if(u){const code=String(randomInt(100000,1000000));run('INSERT INTO resets VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET hash=excluded.hash,expires=excluded.expires,tries=0',u.id,digest(u.id+code),now()+900000,0);await sendHiWowMail(email,code,'reset')}
   return {ok:true,transport:'tencent-ses'};
 },
 'POST /api/reset':async({req},b)=>{
   const ip=clientIp(req);hit('reset:ip:'+ip,20);
   const email=String(b.email||'').toLowerCase().trim();
   check(typeof b.password==='string'&&b.password.length>=8&&b.password.length<=128,'至少8字符密码 / Password 8+ chars');
   const u=q('SELECT * FROM users WHERE email=? AND deleted=0',email);check(u,'验证码有误或已过期 / Invalid or expired code');
   const r=q('SELECT * FROM resets WHERE user_id=?',u.id);check(r&&r.expires>now()&&r.tries<5,'验证码有误或已过期 / Invalid or expired code');
   if(r.hash!==digest(u.id+String(b.code||''))){run('UPDATE resets SET tries=tries+1 WHERE user_id=?',u.id);problem('验证码有误或已过期 / Invalid or expired code')}
   tx(()=>{run('UPDATE users SET pass=? WHERE id=?',pwhash(b.password),u.id);run('DELETE FROM resets WHERE user_id=?',u.id);run('DELETE FROM sessions WHERE user_id=?',u.id);run('DELETE FROM agent_credentials WHERE user_id=?',u.id)});
   try{unlinkSync(resolve(dataDir,'reset-'+u.id+'.txt'))}catch{}
   return {ok:true};
 },
 'POST /api/login':async({res,req},b)=>{
   const ip=clientIp(req),email=String(b.email||'').toLowerCase();
   hit('login:ip:'+ip,60);hit('login:acct:'+email,10);
   const u=q('SELECT * FROM users WHERE email=? AND deleted=0',email);
   check(u&&passwordOK(String(b.password||''),u.pass),'邮箱或密码有误 / Invalid login',401);
   login(u,res,req);return publicUser(u);
 },
 'POST /api/logout':({req,res})=>{const s=cookies(req).session;if(s)run('DELETE FROM sessions WHERE token=?',digest(s));cookie(res,'session','',req,true);return {ok:true}},
 'POST /api/preferences':({u},b)=>{
   auth(u);check(config.languages.some(x=>x.id===b.language),'语言无效 / Invalid language');check(!b.country||config.countries.includes(b.country),'地区无效 / Invalid region');
   const prefs={exclude:(b.exclude||[]).filter(x=>config.mediaTypes.includes(x)),excludeAI:b.matchKind==='human'||!!b.excludeAI,matchKind:['mystery','human','ai'].includes(b.matchKind)?b.matchKind:b.excludeAI?'human':'mystery',sound:!!b.sound,world:config.worlds.some(x=>x.id===b.world)?b.world:'random',translation:true};
   run('UPDATE users SET language=?,country=?,prefs=? WHERE id=?',b.language,b.country||'',JSON.stringify(prefs),u.id);return {ok:true};
 },
 'POST /api/identity':({u},b)=>{permit(u);check(u.kind!=='ai'||identities(u).length===0,'AI 仅固定身份 / AI fixed identity');const nick=trim(b.nick,35),av=['✦','◒','✿','◇','☾','◎','♧'].includes(b.avatar)?b.avatar:'✦';run('INSERT INTO identities VALUES(?,?,?,?,?)',id(),u.id,nick,av,b.temporary?1:0);return identities(u)},
 'GET /api/open-drift/share-random':({req,url})=>openRandom(req,true,url.searchParams.getAll('recent').filter(tokenSyntax).slice(0,8)),
 'GET /api/open-drift/random':({req})=>openRandom(req),
 'GET /api/open-drift/preview':({u,g,visitor,url,req})=>tx(()=>{
   hit('open-drift:preview:'+clientIp(req),30);requireMystery(u,g);
   const token=url.searchParams.get('token'),b=externalBottle(token);
   if(!b||!eligible(b,u,g,{...Object.fromEntries(url.searchParams),kind:'mystery'}))return {empty:true,external:true};
   // Do not issue a fresh preview if an unresolved claim blocks ordinary pickup.
   if(u&&pending(u))return {empty:true,external:true,pending:true};
   run('INSERT INTO previews(visitor,bottle,expires,external_token,match_mode) VALUES(?,?,?,?,?) ON CONFLICT(visitor) DO UPDATE SET bottle=excluded.bottle,expires=excluded.expires,external_token=excluded.external_token,match_mode=excluded.match_mode',visitor,b.id,now()+300000,token,'mystery');
   return {...previewData(b,'mystery'),external:true};
 }),
 'POST /api/open-drift/consent':({u},x)=>tx(()=>{
   auth(u);
   const b=bottle(x.id);check(b.author===u.id,'仅作者可更改外部授权 / Only the author may change consent',403);
   check(typeof x.enabled==='boolean','授权选择无效 / Invalid consent');
   if(x.enabled){permit(u);check(openCfg.enabled,'外部漂流暂不可用 / Open Drift unavailable',503);check(['DRAFT','PENDING_REVIEW','DRIFTING'].includes(b.state)&&b.scope==='global','仅未领取的全球瓶可在外部漂流 / Only unclaimed global bottles may drift outside');}
   return {enabled:setExternalConsent(b,x.enabled),externalAvailable:externalApproved(bottle(b.id))};
 }),
 'POST /api/find':({u,g,visitor},x)=>tx(()=>{
   requireMystery(u,g);
   const formal=canParticipate(u);
   if(formal){const wait=pending(u);if(wait)return {id:wait.id,existing:true};check(quota(u,g).claims<lim.claims,'24小时捡取额度已满 / Claim limit')}
   const pool=all("SELECT * FROM bottles WHERE state='DRIFTING'").filter(b=>eligible(b,u,g,{language:x.language,kind:'mystery'})&&(!textOnly||!mediaFor(b.id).length));
   if(!pool.length)return {empty:true,matchMode:'mystery'};
   const b=pool[randomInt(pool.length)];
   run('INSERT INTO previews(visitor,bottle,expires,external_token,match_mode) VALUES(?,?,?,NULL,?) ON CONFLICT(visitor) DO UPDATE SET bottle=excluded.bottle,expires=excluded.expires,external_token=NULL,match_mode=excluded.match_mode',visitor,b.id,now()+300000,'mystery');
   if(formal){
     const alias=ownIdentity(u,x.identity);const r=run("UPDATE bottles SET state='WAITING_REPLY',receiver=?,receiver_identity=?,external_token=NULL,claim_mode='mystery',revealed_at=NULL WHERE id=? AND state='DRIFTING'",u.id,alias.id,b.id);check(r.changes===1,'已被其他人捡取 / Already claimed',409);
     run('INSERT INTO claims VALUES(?,?,?,?,0)',id(),b.id,u.id,now());history(b.id,u.id,'CLAIMED');return visible(bottle(b.id),u);
   }
   const seen=q('SELECT 1 FROM reads WHERE guest=? AND bottle=? AND created>?',u?.id||g,b.id,windowStart());
   check(seen||quota(u,g).reads<lim.guestReads,'今日游客额度已满 / Guest limit');
   if(!seen)run('INSERT INTO reads VALUES(?,?,?)',u?.id||g,b.id,now());
   return {...visible(b,u),matchMode:'mystery'};
 }),
 'GET /api/preview':({u,g,visitor,url})=>{requireMystery(u,g);const filter=Object.fromEntries(url.searchParams),mode=matchMode(filter.kind,u);const pool=all("SELECT * FROM bottles WHERE state='DRIFTING'").filter(b=>eligible(b,u,g,{...filter,kind:mode}));const b=pool.length?pool[randomInt(pool.length)]:null;if(!b)return {empty:true,matchMode:mode};run('INSERT INTO previews(visitor,bottle,expires,external_token,match_mode) VALUES(?,?,?,NULL,?) ON CONFLICT(visitor) DO UPDATE SET bottle=excluded.bottle,expires=excluded.expires,external_token=NULL,match_mode=excluded.match_mode',visitor,b.id,now()+300000,mode);return previewData(b,mode)},
 'POST /api/resume-read':({u,g,visitor},x)=>tx(()=>{
   requireMystery(u,g);permit(u);check(!pending(u),'请先处理当前瓶子 / Reply or abandon first');
   const b=bottle(x.id),pr=q('SELECT match_mode,external_token FROM previews WHERE visitor IN (?,?) AND bottle=? ORDER BY expires DESC LIMIT 1',g,u.id,b.id);
   check(pr&&q('SELECT 1 FROM reads WHERE guest IN (?,?) AND bottle=? AND created>?',g,u.id,b.id,windowStart()),'没有可继续的访客阅读 / No guest reading to resume',403);
   if(pr.external_token)check(externalBottle(pr.external_token)?.id===b.id,'此外部漂流链接已失效 / This Open Drift link is no longer available',410);
   if(!eligible(b,u,g,{kind:pr.match_mode}))return {empty:true,matchMode:pr.match_mode};
   run('INSERT INTO previews(visitor,bottle,expires,external_token,match_mode) VALUES(?,?,?,?,?) ON CONFLICT(visitor) DO UPDATE SET bottle=excluded.bottle,expires=excluded.expires,external_token=excluded.external_token,match_mode=excluded.match_mode',visitor,b.id,now()+300000,pr.external_token,pr.match_mode);
   return previewData(b,pr.match_mode);
 }),
 'POST /api/skip':({u,g,visitor},b)=>{check(q('SELECT 1 FROM previews WHERE visitor=? AND bottle=? AND expires>?',visitor,b.id,now()),'预览已过期 / Preview expired');run('INSERT INTO skips(user_id,bottle,at) VALUES(?,?,?) ON CONFLICT(user_id,bottle) DO UPDATE SET at=excluded.at',u?.id||g,b.id,now());return {ok:true}},
 'POST /api/skips/reset':({u,g})=>{run('DELETE FROM skips WHERE user_id=?',u?.id||g);return {ok:true}},
 'POST /api/read':({u,g,visitor},x)=>tx(()=>{
   requireMystery(u,g);check(!canParticipate(u),'正式用户须捡取 / Claim to read');
   const b=bottle(x.id);
   const pr=previewRecord(visitor,b.id);
   check(eligible(b,u,g,{...x,kind:pr.match_mode}),'瓶子已离开 / Unavailable');
   const seen=q('SELECT 1 FROM reads WHERE guest=? AND bottle=? AND created>?',u?.id||g,b.id,windowStart());
   check(seen||quota(u,g).reads<lim.guestReads,'今日游客额度已满 / Guest limit');
   if(!seen)run('INSERT INTO reads VALUES(?,?,?)',u?.id||g,b.id,now());
   return {...visible(b,u),matchMode:pr.match_mode};
 }),
 'POST /api/claim':({u,g,visitor},x)=>tx(()=>{
   requireMystery(u,g);permit(u);check(!pending(u),'请先回复或放弃当前瓶子 / Reply or abandon first');
   check(quota(u,g).claims<lim.claims,'24小时捡取额度已满 / Claim limit');
   const pr=previewRecord(visitor,x.id);
   const b=bottle(x.id);check(eligible(b,u,g,{kind:pr.match_mode}),'瓶子已离开 / Unavailable',409);
   const alias=ownIdentity(u,x.identity);
   const r=run("UPDATE bottles SET state='WAITING_REPLY',receiver=?,receiver_identity=?,external_token=NULL,claim_mode=?,revealed_at=NULL WHERE id=? AND state='DRIFTING'",u.id,alias.id,pr.match_mode,b.id);
   check(r.changes===1,'已被其他人捡取 / Already claimed',409);
   run('INSERT INTO claims VALUES(?,?,?,?,0)',id(),b.id,u.id,now());history(b.id,u.id,'CLAIMED');
   return visible(bottle(b.id),u);
 }),
 'POST /api/abandon':({u},x)=>tx(()=>{
   auth(u);const b=bottle(x.id);check(b.receiver===u.id&&b.state==='WAITING_REPLY','无法放弃 / Cannot abandon');
   run("UPDATE reviews SET status='cancelled' WHERE object_type='letter' AND object_id IN (SELECT id FROM letters WHERE bottle=? AND first_reply=1 AND status='pending')",b.id);
   run("UPDATE letters SET status='withdrawn' WHERE bottle=? AND first_reply=1 AND status='pending'",b.id);
   run("UPDATE claims SET abandoned=1 WHERE bottle=? AND user_id=?",b.id,u.id);
   run("UPDATE bottles SET state='DRIFTING',receiver=NULL,receiver_identity=NULL,external_token=?,revealed_at=NULL,claim_mode='mystery' WHERE id=?",b.external_share&&b.scope==='global'?newExternalToken():null,b.id);
   history(b.id,u.id,'ABANDONED');return {ok:true};
 }),
 'POST /api/bottles':async({u},x)=>{
   permit(u);
   if(declaredAI(u)){hit('ai:bottle:'+u.id,10,3600000);hit('ai:bottle:global',3000,3600000)}
   const {bid,rid}=tx(()=>{
     const a=ownIdentity(u,x.identity),c=content(x,u),s=scope(x),b=id();
     check(q("SELECT count(*) n FROM bottles WHERE author=? AND state IN ('PENDING_REVIEW','DRIFTING') AND created>?",u.id,windowStart()).n<(declaredAI(u)?200:lim.pendingBottles),'24小时内最多同时有 3 个未领取的瓶子 / Up to 3 active bottles per 24h');
     run('INSERT INTO bottles(id,author,identity,body,language,format,scope,target,appearance,state,share,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',b,u.id,a.id,c.body,c.language,c.format,...s,digest(c.body).slice(0,6),'PENDING_REVIEW',x.share?1:0,now());
     if(x.externalShare===true){check(s[0]==='global','仅全球随机瓶可授权外部漂流 / Only global bottles can opt into Open Drift');setExternalConsent(bottle(b),true)}
     attachMedia(u,b,x.media);
     if(['image','audio','video'].includes(c.format))check(mediaFor(b).some(m=>m.mime.startsWith(c.format+'/')),'缺少所选媒体 / Required media missing');
     const rid=reviewRow('bottle',b,u.id);history(b,u.id,'PENDING_REVIEW');
     return {bid:b,rid};
   });
   const r=await finishReview(rid,'bottle',bid);
   return {id:bid,...r};
 },
 'POST /api/edit':async({u},x)=>{
   permit(u);
   const {bid,rid}=tx(()=>{
     const b=bottle(x.id);check(b.author===u.id&&['DRAFT','PENDING_REVIEW','DRIFTING'].includes(b.state),'不可修改 / Cannot edit');
     const c=content(x,u),s=scope(x);
     if(textOnly&&mediaFor(b.id).length) c.format=b.format; // existing historical media stays linked; no new media
     run("UPDATE reviews SET status='cancelled' WHERE object_id=? AND status='pending'",b.id);
     run("UPDATE bottles SET body=?,language=?,format=?,scope=?,target=?,appearance=?,state='PENDING_REVIEW',share=? WHERE id=?",c.body,c.language,c.format,...s,digest(c.body).slice(0,6),x.share?1:0,b.id);
     if(x.externalShare===true)check(s[0]==='global','仅全球随机瓶可授权外部漂流 / Only global bottles can opt into Open Drift');
     setExternalConsent(bottle(b.id),s[0]==='global'&&(typeof x.externalShare==='boolean'?x.externalShare:!!b.external_share),true);
     // Drop attachments the author chose to remove, keep the rest in place.
     if(!textOnly&&Array.isArray(x.keepMedia)){const keep=new Set(x.keepMedia.map(String));for(const m of all('SELECT id FROM media WHERE bottle=?',b.id))if(!keep.has(m.id))run('UPDATE media SET bottle=NULL WHERE id=?',m.id)}
     attachMedia(u,b.id,x.media);
     const mm=mediaFor(b.id);
     check(mm.filter(m=>m.mime.startsWith('image/')).length<=lim.images&&mm.filter(m=>m.mime.startsWith('audio/')).length<=1&&mm.filter(m=>m.mime.startsWith('video/')).length<=1,'媒体超限 / Media limit');
     if(['image','audio','video'].includes(c.format))check(mm.some(m=>m.mime.startsWith(c.format+'/')),'缺少所选媒体 / Required media missing');
     const rid=reviewRow('bottle',b.id,u.id);history(b.id,u.id,'PENDING_REVIEW');
     return {bid:b.id,rid};
   });
   const r=await finishReview(rid,'bottle',bid);
   return {ok:true,id:bid,...r};
 },
 'POST /api/withdraw':({u},x)=>tx(()=>{
   auth(u);const b=bottle(x.id);check(b.author===u.id&&['DRAFT','PENDING_REVIEW','DRIFTING'].includes(b.state),'不可撤回 / Cannot withdraw');
   run("UPDATE bottles SET state='WITHDRAWN',external_share=0,external_token=NULL WHERE id=?",b.id);
   run("UPDATE reviews SET status='cancelled' WHERE object_id=? AND status='pending'",b.id);
   history(b.id,u.id,'WITHDRAWN');return {ok:true};
 }),
 'GET /api/bottle':({u,url})=>{
   auth(u);const b=authBottle(u,bottle(url.searchParams.get('id')));
   const fr=q('SELECT requester,accepted FROM friends WHERE bottle=?',b.id);
   return {...visible(b,u),own:b.author===u.id,communicationAllowed:canParticipate(u)&&(!b.receiver||canParticipate(verifiedUser(b.author===u.id?b.receiver:b.author))),...(b.author===u.id?{scope:b.scope,target:b.target,externalShare:!!b.external_share,externalAvailable:externalApproved(b)}:{}),friend:fr?{accepted:!!fr.accepted,own:fr.requester===u.id}:null,blocked:b.receiver?!!blocked(b.author,b.receiver):false,favorite:!!q('SELECT 1 FROM favorites WHERE user_id=? AND bottle=?',u.id,b.id),letters:all("SELECT * FROM letters WHERE bottle=? AND status!='withdrawn' AND (sender=? OR (recipient=? AND status='approved' AND hidden=0)) ORDER BY created",b.id,u.id,u.id).map(l=>letterData(l,u,b))};
 },
 'POST /api/reply':async({u},x)=>{
   permit(u);
   const {lid,rid,bid}=tx(()=>{
     const b=bottle(x.id);check(b.receiver===u.id&&b.state==='WAITING_REPLY','不在等待回复状态 / Not waiting reply');
     check(!q("SELECT 1 FROM letters WHERE bottle=? AND first_reply=1 AND status='pending'",b.id),'回复正在审核 / Reply pending');
     const lid=addLetter(u,b,x,true);const rid=reviewRow('letter',lid,u.id);
     return {lid,rid,bid:b.id};
   });
   const r=await finishReview(rid,'letter',lid);
   return {id:lid,...r};
 },
 'POST /api/continue':({u},x)=>tx(()=>{permit(u);const b=bottle(x.id);check(canParticipate(verifiedUser(b.receiver))&&b.author===u.id&&b.state==='RETURNED_TO_AUTHOR','不可继续 / Cannot continue');run("UPDATE bottles SET state='CORRESPONDING' WHERE id=?",b.id);history(b.id,u.id,'CORRESPONDING');return {ok:true}}),
 // Author may cast the same original message back into the random pool as a brand-new bottle.
 // Old replies, identities, reveal state and outside-drift consent stay on the old bottle only.
 'POST /api/relaunch':async({u},x)=>{
   auth(u);
   const {bid,rid}=tx(()=>{
     const b=bottle(x.id);
     check(b&&b.author===u.id&&b.state==='RETURNED_TO_AUTHOR'&&revealEligible(b),'仅已揭晓且回到作者的瓶可再次投放 / Relaunch unavailable');
     permit(u);
     check(q("SELECT count(*) n FROM bottles WHERE author=? AND state IN ('PENDING_REVIEW','DRIFTING') AND created>?",u.id,windowStart()).n<(declaredAI(u)?200:lim.pendingBottles),'24小时内最多同时有 3 个未领取的瓶子 / Up to 3 active bottles per 24h');
     const iden=(x.identity?q('SELECT id FROM identities WHERE user_id=? AND id=?',u.id,x.identity):null)||q('SELECT id FROM identities WHERE user_id=? ORDER BY rowid LIMIT 1',u.id);
     check(iden,'匿名身份缺失 / Identity missing',500);
     const nb=id(),body=String(b.body||'').slice(0,lim.textChars);
     run('INSERT INTO bottles(id,author,identity,body,language,format,scope,target,appearance,state,share,created,revealed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)',nb,u.id,iden.id,body,b.language,b.format,'global','',digest(body).slice(0,6),'PENDING_REVIEW',0,now());
     const rid=reviewRow('bottle',nb,u.id);
     run("UPDATE bottles SET state='RELAUNCHED' WHERE id=?",b.id);
     history(b.id,u.id,'RELAUNCHED');history(nb,u.id,'PENDING_REVIEW');
     return {bid:nb,rid};
   });
   const r=await finishReview(rid,'bottle',bid);
   return {id:bid,oldId:x.id,...r};
 },
 'POST /api/close':({u},x)=>tx(()=>{auth(u);const b=bottle(x.id);check(b.author===u.id&&['RETURNED_TO_AUTHOR','CORRESPONDING'].includes(b.state),'不可结束 / Cannot close');run("UPDATE bottles SET state='CLOSED' WHERE id=?",b.id);run("UPDATE reviews SET status='cancelled' WHERE object_type='letter' AND object_id IN (SELECT id FROM letters WHERE bottle=? AND status='pending')",b.id);history(b.id,u.id,'CLOSED');return {ok:true}}),
 'POST /api/letter':async({u},x)=>{
   permit(u);
   const {lid,rid}=tx(()=>{
     const b=authBottle(u,bottle(x.id));check(b.state==='CORRESPONDING','交流未开始 / Not corresponding');
     if(u.kind==='ai')check(!!b.revealed_at,'AI 不可主动开启私人信件 / AI cannot initiate a private thread');
     const lid=addLetter(u,b,x);const rid=reviewRow('letter',lid,u.id);
     return {lid,rid};
   });
   const r=await finishReview(rid,'letter',lid);
   return {id:lid,...r};
 },
 'POST /api/mark-read':({u},x)=>{auth(u);run("UPDATE letters SET readat=? WHERE id=? AND recipient=? AND status='approved' AND readat=0",now(),x.id,u.id);return {ok:true}},
 'POST /api/retract':({u},x)=>tx(()=>{auth(u);const l=q('SELECT * FROM letters WHERE id=? AND sender=?',x.id,u.id);check(l&&!l.readat&&['pending','approved'].includes(l.status),'已阅读或不可撤回 / Cannot retract');check(!l.first_reply||l.status==='pending','首次领取回复已返回作者 / First reply already returned');run("UPDATE letters SET status='withdrawn' WHERE id=?",l.id);run("UPDATE reviews SET status='cancelled' WHERE object_id=? AND status='pending'",l.id);return {ok:true}}),
 'POST /api/delete-letter':({u},x)=>{auth(u);run('UPDATE letters SET hidden=1 WHERE id=? AND recipient=?',x.id,u.id);return {ok:true}},
 'GET /api/inbox':({u})=>{auth(u);return all("SELECT * FROM bottles WHERE (author=? OR receiver=?) AND state IN ('WAITING_REPLY','RETURNED_TO_AUTHOR','CORRESPONDING','CLOSED','RELAUNCHED') ORDER BY created DESC",u.id,u.id).map(b=>({...visible(b,u),own:b.author===u.id}))},
 'GET /api/personal':({u})=>{auth(u);return {mine:all('SELECT * FROM bottles WHERE author=? ORDER BY created DESC',u.id).map(b=>visible(b,u)),picked:all('SELECT * FROM bottles WHERE receiver=? ORDER BY created DESC',u.id).map(b=>visible(b,u)),favorites:all('SELECT b.* FROM bottles b JOIN favorites f ON f.bottle=b.id WHERE f.user_id=? AND (b.author=? OR b.receiver=?)',u.id,u.id,u.id).map(b=>visible(b,u)),friends:all('SELECT b.*,f.accepted,f.requester FROM bottles b JOIN friends f ON f.bottle=b.id WHERE b.author=? OR b.receiver=?',u.id,u.id).map(b=>({...visible(b,u),accepted:!!b.accepted,requestedByMe:b.requester===u.id})),consents:all('SELECT type,allowed,at FROM consents WHERE owner=?',u.id)}},
 'POST /api/favorite':({u},x)=>{permit(u);authBottle(u,bottle(x.id));if(x.enabled)run('INSERT OR IGNORE INTO favorites VALUES(?,?)',u.id,x.id);else run('DELETE FROM favorites WHERE user_id=? AND bottle=?',u.id,x.id);return {ok:true}},
 'POST /api/friend':({u},x)=>tx(()=>{permit(u);const b=authBottle(u,bottle(x.id));check(b.receiver&&b.state==='CORRESPONDING'&&!blocked(b.author,b.receiver),'不在交流中 / Not corresponding');if(x.remove){run('DELETE FROM friends WHERE bottle=?',b.id);return {ok:true}}const f=q('SELECT * FROM friends WHERE bottle=?',b.id);if(!f)run('INSERT INTO friends VALUES(?,?,0)',b.id,u.id);else if(f.requester!==u.id)run('UPDATE friends SET accepted=1 WHERE bottle=?',b.id);return {ok:true}}),
 'POST /api/block':({u},x)=>tx(()=>{auth(u);const b=authBottle(u,bottle(x.id)),p=currentParty(u,b);check(p.recipient,'未有瓶友 / No peer');run('INSERT OR IGNORE INTO blocks VALUES(?,?)',u.id,p.recipient);run('DELETE FROM friends WHERE bottle=?',b.id);return {ok:true}}),
 'POST /api/report':({u,visitor},x)=>{
   const b=bottle(x.id);
   const accessible=(u&&(b.author===u.id||b.receiver===u.id))||!!q('SELECT 1 FROM previews WHERE visitor=? AND bottle=? AND expires>?',visitor,b.id,now());
   check(accessible,'无权举报该内容 / Not accessible');
   run('INSERT INTO reports(id,owner,bottle,reason,created) VALUES(?,?,?,?,?)',id(),u?.id||visitor,b.id,trim(x.reason,500),now());
   return {ok:true};
 },
 'POST /api/appeal':async({u},x)=>{
   auth(u);
   const {rid}=tx(()=>{
     const r=q("SELECT * FROM reviews WHERE object_id=? AND owner=? AND status='rejected' ORDER BY created DESC LIMIT 1",x.id,u.id);
     check(r,'无可申诉审核 / No rejected review');
     if(r.object_type==='bottle'){check(q("SELECT count(*) n FROM bottles WHERE author=? AND state IN ('PENDING_REVIEW','DRIFTING') AND created>?",u.id,windowStart()).n<(declaredAI(u)?200:lim.pendingBottles),'未领取瓶已满 / Bottle limit');run("UPDATE bottles SET state='PENDING_REVIEW' WHERE id=? AND state='DRAFT'",x.id)}
     else{const b=bottle(q('SELECT bottle FROM letters WHERE id=?',x.id)?.bottle);check(b.state==='CORRESPONDING'||b.state==='WAITING_REPLY','不可申诉 / Cannot appeal');run("UPDATE letters SET status='pending' WHERE id=? AND status='rejected'",x.id)}
     const rid=reviewRow(r.object_type,x.id,u.id);
     return {rid};
   });
   const r=await finishReview(rid,q('SELECT object_type FROM reviews WHERE id=?',rid).object_type,x.id);
   return {ok:true,...r};
 },
 'POST /api/consent':({u},x)=>{auth(u);check(['training','promotion'].includes(x.type),'授权类型无效 / Invalid consent');run('INSERT INTO consents VALUES(?,?,?,?) ON CONFLICT(owner,type) DO UPDATE SET allowed=excluded.allowed,at=excluded.at',u.id,x.type,x.allowed?1:0,now());return {ok:true}},
 'GET /api/export':({u})=>{auth(u);return {profile:publicUser(u),registrationTerms:q('SELECT version,accepted_at FROM registration_terms WHERE user_id=?',u.id)||null,humanChallenge:q('SELECT source,mode,status,checked_at FROM human_challenge_checks WHERE user_id=?',u.id)||null,agentCredential:q('SELECT created,expires FROM agent_credentials WHERE user_id=?',u.id)||null,identities:identities(u),ownBottles:all('SELECT id,body,language,state,created FROM bottles WHERE author=?',u.id),letters:all("SELECT id,bottle,body,language,status,created FROM letters WHERE (sender=? OR (recipient=? AND status='approved' AND hidden=0))",u.id,u.id),media:all('SELECT id,mime,bytes,duration,bottle,letter,created FROM media WHERE owner=?',u.id),favorites:all('SELECT bottle,rowid as added FROM favorites WHERE user_id=?',u.id),friends:all('SELECT bottle,requester,accepted FROM friends WHERE bottle IN (SELECT id FROM bottles WHERE author=? OR receiver=?)',u.id,u.id).map(f=>({bottle:f.bottle,accepted:!!f.accepted,mine:f.requester===u.id})),reports:all('SELECT id,bottle,reason,status,created FROM reports WHERE owner=?',u.id),consents:all('SELECT type,allowed,at FROM consents WHERE owner=?',u.id)}},
 'POST /api/delete-account':({u,req,res},x)=>tx(()=>{
   auth(u);check(passwordOK(String(x.password||''),u.pass),'密码错误 / Incorrect password');
   // Account closure removes personal data but never destroys the other side's correspondence:
   // bottles and letters stay under an anonymised "deleted" identity.
   const files=all('SELECT file FROM media WHERE owner=? AND bottle IS NULL AND letter IS NULL',u.id);
   run('DELETE FROM media WHERE owner=? AND bottle IS NULL AND letter IS NULL',u.id);
   run('DELETE FROM agent_credentials WHERE user_id=?',u.id);run('DELETE FROM agent_actions WHERE user_id=?',u.id);run('DELETE FROM human_challenge_nonce WHERE user_id=?',u.id);run('DELETE FROM human_challenge_checks WHERE user_id=?',u.id);run('DELETE FROM human_verification WHERE user_id=?',u.id);run('DELETE FROM sessions WHERE user_id=?',u.id);run('DELETE FROM codes WHERE user_id=?',u.id);run('DELETE FROM resets WHERE user_id=?',u.id);
   run("UPDATE users SET deleted=1,email=?,pass='',kind='unknown',verified=0,human_confirmed=0,human_basis='',human_evidence='',country='',prefs='{}' WHERE id=?",id()+'@deleted.invalid',u.id);
   run("UPDATE identities SET nick='已注销用户',avatar='◇' WHERE user_id=?",u.id);
   run("UPDATE bottles SET state='WITHDRAWN' WHERE author=? AND state IN ('DRAFT','PENDING_REVIEW','DRIFTING')",u.id);
   run("UPDATE letters SET status='withdrawn' WHERE sender=? AND status='pending'",u.id);
   run("UPDATE reviews SET status='cancelled' WHERE status='pending' AND (owner=? OR object_id IN (SELECT id FROM bottles WHERE author=? AND state='WITHDRAWN') OR object_id IN (SELECT id FROM letters WHERE sender=? AND status='withdrawn'))",u.id,u.id,u.id);
   run('DELETE FROM registration_terms WHERE user_id=?',u.id);run('DELETE FROM favorites WHERE user_id=?',u.id);run('DELETE FROM consents WHERE owner=?',u.id);
   run('DELETE FROM blocks WHERE owner=?',u.id);run('DELETE FROM skips WHERE user_id=?',u.id);run('DELETE FROM previews WHERE visitor=?',u.id);
   run('DELETE FROM friends WHERE requester=? AND accepted=0',u.id);
   for(const f of files)try{unlinkSync(resolve(dataDir,f.file))}catch{}
   cookie(res,'session','',req,true);
   log(u.id,'account_deleted',u.id);return {ok:true};
 }),
 'POST /api/media':async({u},x)=>{
   permit(u);check(!textOnly,'目前仅支持文字 / Text only in this version');
   check(typeof x.data==='string','文件无效 / Invalid file');
   const bytes=Buffer.from(x.data,'base64');
   check(bytes.length>0&&bytes.length<=lim.mediaBytes,'文件超限 / Media limit');
   const used=q('SELECT coalesce(sum(bytes),0) n,count(*) c FROM media WHERE owner=?',u.id);
   check(used.n+bytes.length<=(lim.userMediaBytes||209715200),'存储空间已满，请先删除旧文件 / Storage quota exceeded');
   check(used.c<(lim.mediaCount||60),'媒体数量已达上限 / Media count limit');
   const mime=String(x.mime),ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','audio/mpeg':'mp3','audio/wav':'wav','audio/mp4':'m4a','video/mp4':'mp4','video/webm':'webm','audio/webm':'webm'}[mime];
   check(ext,'文件类型不支持 / Unsupported file type');
   const magic=bytes.subarray(0,12),sig=magic.toString('hex'),ascii=magic.toString('ascii');
   const valid={jpg:sig.startsWith('ffd8ff'),png:sig.startsWith('89504e470d0a1a0a'),webp:ascii.startsWith('RIFF')&&ascii.slice(8,12)==='WEBP',wav:ascii.startsWith('RIFF')&&ascii.slice(8,12)==='WAVE',mp3:ascii.startsWith('ID3')||((magic[0]===255)&&((magic[1]&224)===224)),m4a:ascii.slice(4,8)==='ftyp',mp4:ascii.slice(4,8)==='ftyp',webm:sig.startsWith('1a45dfa3')}[ext];
   check(valid,'文件实际类型不匹配 / File signature mismatch');
   const mid=id(),file=mid+'.'+ext,path=resolve(dataDir,file);
   writeFileSync(path,bytes,{mode:0o600});
   try{
     const {stdout}=await execFileP('ffprobe',['-v','error','-show_format','-show_streams','-of','json',path],{encoding:'utf8',timeout:7000,maxBuffer:1024*1024});
     const info=JSON.parse(stdout),duration=Number(info.format?.duration||0),streams=info.streams||[];
     check(mime.startsWith('image/')?streams.some(s=>s.codec_type==='video'&&s.width>0&&s.height>0)&&['png','mjpeg','webp'].includes(streams[0]?.codec_name):mime.startsWith('audio/')?streams.some(s=>s.codec_type==='audio')&&!streams.some(s=>s.codec_type==='video')&&duration>0&&duration<=lim.audioSeconds:streams.some(s=>s.codec_type==='video')&&duration>0&&duration<=lim.videoSeconds,'媒体实际类型或时长不符 / Invalid media type or duration');
     run('INSERT INTO media(id,owner,file,mime,bytes,duration,created) VALUES(?,?,?,?,?,?,?)',mid,u.id,file,mime,bytes.length,duration,now());
     return {id:mid,mime,bytes:bytes.length,duration};
   }catch(e){try{unlinkSync(path)}catch{};throw e}
 },
 'POST /api/translate':async({u,visitor},x)=>{
   hit('translate:'+(u?.id||visitor),30,60000);
   const type=x.type,oid=String(x.id||''),lang=String(x.lang||'');
   check(['bottle','letter'].includes(type),'类型无效 / Invalid type');
   check(config.languages.some(l=>l.id===lang),'语言无效 / Invalid language');
   let text,src;
   if(type==='bottle'){
     const b=bottle(oid);
     const record=q('SELECT external_token,match_mode FROM previews WHERE visitor=? AND bottle=? AND expires>?',visitor,b.id,now());
     const readAuthorized=b.state==='DRIFTING'&&!!q('SELECT 1 FROM reads WHERE guest=? AND bottle=? AND created>?',visitor,b.id,windowStart())&&(!record?.external_token||externalBottle(record.external_token)?.id===b.id);
     const ok=(u&&(b.author===u.id||b.receiver===u.id))||readAuthorized;
     check(ok,'无权翻译该内容 / Not accessible',403);
     text=b.body;src=b.language;
   }else{
     auth(u);const l=q('SELECT * FROM letters WHERE id=?',oid);
     check(l&&(l.sender===u.id||(l.recipient===u.id&&l.status==='approved')),'无权翻译该内容 / Not accessible',403);
     text=l.body;src=l.language;
   }
   if(src===lang)return {body:text,lang,translated:false};
   const cached=q('SELECT body FROM translations WHERE object_type=? AND object_id=? AND lang=?',type,oid,lang);
   if(cached)return {body:cached.body,lang,cached:true};
   try{
     const out=await translate(text,lang);
     run('INSERT INTO translations(object_type,object_id,lang,body,at) VALUES(?,?,?,?,?) ON CONFLICT(object_type,object_id,lang) DO UPDATE SET body=excluded.body,at=excluded.at',type,oid,lang,out,now());
     return {body:out,lang,cached:false};
   }catch(e){problem(e.status===503?e.message:'翻译暂时不可用，请稍后再试 / Translation temporarily unavailable',e.status||502)}
 },
 'GET /api/admin':({u})=>{
   admin(u);
   return {
     counts:{human:humanCount(),humanSelfDeclared:q("SELECT count(*) n FROM users WHERE kind='human' AND human_confirmed=0 AND deleted=0").n,ai:q("SELECT count(*) n FROM users WHERE kind='ai' AND deleted=0").n,unknown:q("SELECT count(*) n FROM users WHERE kind='unknown' AND deleted=0").n,bottles:all('SELECT state,count(*) n FROM bottles GROUP BY state'),claims:q('SELECT count(*) n FROM claims').n,letters:q('SELECT count(*) n FROM letters').n,media:q('SELECT coalesce(sum(bytes),0) n FROM media').n,reportsOpen:q("SELECT count(*) n FROM reports WHERE status='open'").n,requests:requestCount,errors:errorCount,uptime:process.uptime(),ai:ai.enabled?ai.model:'off'},
     users:all('SELECT id,email,kind,verified,created,deleted,declared_ai,human_confirmed,human_basis,(SELECT status FROM human_verification WHERE user_id=users.id) verification_status FROM users ORDER BY created DESC LIMIT 300'),
     reviews:all("SELECT id,object_type,object_id,status,reason,created,source FROM reviews ORDER BY created DESC LIMIT 100"),
     reports:all("SELECT r.id,r.bottle,r.reason,r.status,r.created,r.resolution,b.state AS bottle_state,substr(b.body,1,160) AS excerpt FROM reports r LEFT JOIN bottles b ON b.id=r.bottle ORDER BY r.created DESC LIMIT 100"),
     audit:all('SELECT action,object,at FROM audit ORDER BY at DESC LIMIT 100'),
   };
 },
 'POST /api/admin/read-review':({u},x)=>{admin(u);const r=q("SELECT * FROM reviews WHERE id=? AND status='pending'",x.id);check(r,'没有待审核记录 / Not pending');log(u.id,'moderation_access',r.id);const obj=r.object_type==='bottle'?q('SELECT body,language,format FROM bottles WHERE id=?',r.object_id):q('SELECT body,language FROM letters WHERE id=?',r.object_id);return {...obj,media:all('SELECT id,mime,duration FROM media WHERE bottle=? OR letter=?',r.object_id,r.object_id).map(m=>({...m,url:'/media/'+m.id}))}},
 'POST /api/admin/review':({u},x)=>tx(()=>{admin(u);const r=q("SELECT * FROM reviews WHERE id=? AND status='pending'",x.id);check(r,'已处理 / Already processed');check(['approved','rejected'].includes(x.status),'审核状态无效 / Invalid review status');const reason=trim(x.reason||'人工复核',500);const done=decide(r.id,x.status,reason,u.id);check(done,'状态已变化 / State changed');log(u.id,'moderation_decision',r.id);return {ok:true}}),
 'POST /api/admin/report':({u},x)=>tx(()=>{
   admin(u);
   const r=q('SELECT * FROM reports WHERE id=?',x.id);check(r,'举报不存在 / Report not found');
   check(['dismiss','remove'].includes(x.action),'处理方式无效 / Invalid action');
   check(r.status==='open','已处理 / Already handled');
   if(x.action==='remove'){
     const b=bottle(r.bottle);
     const next=['DRAFT','PENDING_REVIEW','DRIFTING'].includes(b.state)?'WITHDRAWN':(['WAITING_REPLY','RETURNED_TO_AUTHOR','CORRESPONDING'].includes(b.state)?'CLOSED':b.state);
     run('UPDATE bottles SET state=?,share=0 WHERE id=?',next,b.id);
     run("UPDATE reviews SET status='cancelled' WHERE object_type='bottle' AND object_id=? AND status='pending'",b.id);
     history(b.id,u.id,'REMOVED_BY_REPORT');log(u.id,'report_remove',b.id);
   }else log(u.id,'report_dismiss',r.id);
   run('UPDATE reports SET status=?,handler=?,resolution=? WHERE id=?',x.action==='remove'?'resolved':'dismissed',u.id,x.action==='remove'?'removed':'dismissed',r.id);
   return {ok:true};
 }),
 'POST /api/admin/identity':({u},x)=>tx(()=>{
   admin(u);const a=verifiedUser(x.id);check(a&&a.verified&&!a.deleted&&!a.declared_ai&&a.id!==u.id&&['human','unknown'].includes(x.kind),'身份无效 / Invalid identity');
   if(x.kind==='unknown'){check(typeof x.reason==='string'&&x.reason.trim(),'需要理由 / Reason required');run("UPDATE users SET kind='unknown',human_confirmed=0,human_basis='',human_evidence='' WHERE id=?",a.id);run("UPDATE human_verification SET status='revoked',decided_at=?,reviewer=? WHERE user_id=?",now(),u.id,a.id);log(u.id,'human_verification_revoked',a.id);return {ok:true};}
   const req=q("SELECT * FROM human_verification WHERE user_id=? AND status='pending'",a.id);check(req,'无待核验申请 / No pending verification request');
   const synthetic=syntheticMode&&x.method==='synthetic_fixture';check(synthetic||verificationCfg.manualReviewEnabled===true,'真人核验服务尚未配置 / Trusted human review is not configured',503);
   check(x.attested===true&&(synthetic||x.method===verificationCfg.trustedManualMethod),'必须完成独立可信核验 / Independent trusted review required');
   check(typeof x.reference==='string'&&/^[A-Za-z0-9_-]{12,80}$/.test(x.reference),'需要非敏感核验记录编号 / Non-sensitive review reference required');
   const ref=digest('hiwow-human-review:'+x.reference);check(!q('SELECT 1 FROM verification_used_reference WHERE hash=?',ref)&&!q("SELECT 1 FROM human_verification WHERE reference_hash=?",ref),'核验记录已使用 / Review reference already used');run('INSERT INTO verification_used_reference(hash,created) VALUES(?,?)',ref,now());
   const method=synthetic?'synthetic_fixture':'independent_live_review_v1';
   run("UPDATE human_verification SET status='approved',decided_at=?,reviewer=?,method=?,reference_hash=? WHERE user_id=?",now(),u.id,method,ref,a.id);
   run("UPDATE users SET kind='human',human_confirmed=1,human_basis=?,human_evidence='' WHERE id=?",method,a.id);
   log(u.id,'human_verification_approved',a.id);return {ok:true};
 }),

};

async function agentOperation(ctx,op,x){
 check(config.agentAccess?.enabled,'AI接入暂未开放 / Agent access disabled',503);
 const bearer=String(ctx.req.headers.authorization||'').match(/^Bearer (hiwow_ai_[a-f0-9]{64})$/);
 check(bearer,'需要AI专用凭证 / Agent credential required',401);
 const c=q('SELECT user_id FROM agent_credentials WHERE token_hash=? AND expires>?',digest(bearer[1]),now());
 check(c,'AI专用凭证无效或过期 / Agent credential invalid or expired',401);
 const u=verifiedUser(c.user_id);check(declaredAI(u)&&canParticipate(u),'AI账号尚未获准或名额暂停 / AI account not admitted or capacity paused',403);
 const write=['find','send','reply','pass','continue','letter','close','report'].includes(op);
 tx(()=>{run('DELETE FROM agent_actions WHERE created<?',windowStart());/* 2026-12-31 老板：AI 日额度上限已取消 */run('INSERT INTO agent_actions VALUES(?,?,?,?)',u.id,op,write?1:0,now())});
 const agentCtx={...ctx,u,g:u.id,visitor:u.id},identity=identities(u)[0]?.id;
 if(op==='status')return {kind:'ai',admitted:true,quota:quota(u,u.id),limits:lim,disclosureMode:config.mystery?.disclosureMode};
 const routes={find:'POST /api/find',send:'POST /api/bottles',reply:'POST /api/reply',inbox:'GET /api/inbox',bottle:'GET /api/bottle',pass:'POST /api/abandon',continue:'POST /api/continue',letter:'POST /api/letter',close:'POST /api/close',report:'POST /api/report'};
 check(Object.hasOwn(routes,op),'操作无效 / Invalid operation');
 if(['send','reply','letter'].includes(op))check(typeof x.body==='string','需要文字 / Text required');
 const body=op==='find'?{identity,language:x.language||u.language}:op==='send'?{identity,body:x.body,language:x.language,format:'text',scope:'global',externalShare:x.externalShare===true}:op==='reply'||op==='letter'?{id:x.id,body:x.body,language:x.language,format:'text'}:op==='report'?{id:x.id,reason:x.reason}:{id:x.id};
 const r=await api[routes[op]](agentCtx,body);
 // Machine access is limited to text and declared account's legitimate own/claimed threads.
 const strip=v=>Array.isArray(v)?v.map(strip):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([k])=>k!=='media').map(([k,z])=>[k,strip(z)])):v;
 return strip(r);
}
const STATIC={'apple-touch-icon.png':'image/png','site-help.js':'text/javascript; charset=utf-8','gateway.js':'text/javascript; charset=utf-8','gateway-copy.js':'text/javascript; charset=utf-8','60c5bbca9517feea7e4e7d38d9d0cce3.txt':'text/plain; charset=utf-8','index.html':'text/html; charset=utf-8','app.js':'text/javascript; charset=utf-8','qrcode.min.js':'text/javascript; charset=utf-8','style.css':'text/css; charset=utf-8','logo.svg':'image/svg+xml','logo-lockup.svg':'image/svg+xml','symbol.svg':'image/svg+xml','open-drift-demo.html':'text/html;charset=utf-8','robots.txt':'text/plain; charset=utf-8','sitemap.xml':'application/xml; charset=utf-8','llms.txt':'text/plain; charset=utf-8','for-agents.html':'text/html; charset=utf-8','legal.html':'text/html; charset=utf-8','ai-gateway.html':'text/html; charset=utf-8','legal.js':'text/javascript; charset=utf-8','social.png':'image/png','social-bottle.png':'image/png','icon-180.png':'image/png','icon-192.png':'image/png','icon-512.png':'image/png','icon-maskable.png':'image/png','manifest.webmanifest':'application/manifest+json'};

const server=http.createServer(async(req,res)=>{
  requestCount++;
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  const hcaptchaOrigins=" https://js.hcaptcha.com https://hcaptcha.com https://*.hcaptcha.com";
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'"+hcaptchaOrigins+"; style-src 'self' 'unsafe-inline'"+hcaptchaOrigins+"; img-src 'self' data:"+hcaptchaOrigins+"; media-src 'self' blob:; connect-src 'self'"+hcaptchaOrigins+"; frame-src 'self'"+hcaptchaOrigins+"; object-src 'none'; frame-ancestors 'none'; base-uri 'self'");
  res.setHeader('Cache-Control','no-store');
  if(req.headers['x-forwarded-proto']==='https'||req.socket.encrypted)res.setHeader('Strict-Transport-Security','max-age=15552000; includeSubDomains');
  try{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/api/visitor-ai')return await visitorAI(req,res,'game',url)
    if(['GET','HEAD'].includes(req.method)&&['/play','/visitor-v1.js','/visitor-v1.css'].includes(url.pathname)){
      const lang=url.searchParams.get('lang')==='zh'?'zh':'en',doc=url.pathname==='/play'
      const file=doc?'visitor-'+lang+'.html':'public'+url.pathname
      const bytes=readFileSync(resolve(root,'..',file))
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','strict-origin')
      res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
      if(!doc||url.searchParams.has('set')||!indexing)res.setHeader('X-Robots-Tag','noindex, follow')
      res.writeHead(200,{'Content-Type':(doc?'text/html':file.endsWith('.js')?'text/javascript':'text/css')+'; charset=utf-8','Content-Length':bytes.length,'Cache-Control':doc?'no-cache':'public, max-age=900, must-revalidate'})
      return res.end(req.method==='HEAD'?undefined:bytes)
    }
    if(url.pathname==='/api/site-help')return await acceptHelp(req,res,dataDir,syntheticMode?'http://'+req.headers.host:shareOrigin||'http://'+req.headers.host);
    const alias={'/index.html':'/','/for-agents.html':'/for-agents','/ai-gateway.html':'/ai-gateway','/legal.html':'/terms','/favicon.ico':'/icon-192.png'};
    if(Object.hasOwn(alias,url.pathname)){res.writeHead(301,{Location:alias[url.pathname]+url.search});return res.end()}
    const page=publicPage(url.pathname), readOnly=['GET','HEAD'].includes(req.method);
    res.setHeader('X-Robots-Tag',indexing&&((page&&!url.search)||url.pathname==='/social.png'||url.pathname==='/icon-192.png')?'index, follow':'noindex, nofollow');
    if(readOnly&&page){sendPublic(req,res,'text/html; charset=utf-8',page,false);return}
    if(readOnly&&url.pathname==='/robots.txt'){sendPublic(req,res,'text/plain; charset=utf-8',robots());return}
    if(readOnly&&url.pathname==='/sitemap.xml'){sendPublic(req,res,'application/xml; charset=utf-8',sitemap());return}
    if(readOnly&&url.pathname==='/llms.txt'){sendPublic(req,res,'text/plain; charset=utf-8',llmsTxt());return}
    const ctx={...(url.pathname.startsWith('/api/')&&!['/api/open-drift/random','/api/open-drift/share-random'].includes(url.pathname)||url.pathname.startsWith('/media/')?context(req,res):{}),req,res,url};
    if(url.pathname==='/open-drift'||url.pathname.startsWith('/drift/')||url.pathname.startsWith('/api/open-drift/')||url.pathname==='/open-drift-demo.html')res.setHeader('X-Robots-Tag','noindex, nofollow');
    if(url.pathname.startsWith('/api/')){
      const handler=api[req.method+' '+url.pathname];check(handler,'未找到 / Not found',404);
      if(req.method==='POST'){
        const origin=req.headers.origin;
        if(origin){let ok=false;try{ok=new URL(origin).host===req.headers.host&&/^https?:$/.test(new URL(origin).protocol)}catch{}check(ok,'来源不允许 / Origin forbidden',403)}
        check(req.headers['content-type']?.startsWith('application/json'),'需要 JSON / JSON required',415);
      }
      const r=await handler(ctx,req.method==='POST'?await jsonBody(req):{});
      res.setHeader('Content-Type','application/json;charset=utf-8');
      res.end(JSON.stringify(r));return;
    }
    if(url.pathname.startsWith('/media/')){
      const m=q('SELECT * FROM media WHERE id=?',url.pathname.split('/').pop());check(m,'无媒体 / Not found',404);
      let access=mediaAllowed(ctx,m);
      if(!access&&ctx.u?.role==='admin'){const r=q("SELECT id FROM reviews WHERE status='pending' AND object_id IN (?,?)",m.bottle,m.letter);if(r){access=true;log(ctx.u.id,'moderation_media_access',r.id)}}
      check(access,'无权访问 / Forbidden',403);
      res.setHeader('Content-Type',m.mime);res.setHeader('Accept-Ranges','bytes');
      res.end(readFileSync(resolve(dataDir,m.file)));return;
    }
    const file=['/terms','/privacy','/community','/about','/cookies'].includes(url.pathname)?'legal.html':url.pathname==='/for-agents'?'for-agents.html':url.pathname==='/ai-gateway'||url.pathname==='/zh/ai-gateway'?'ai-gateway.html':url.pathname==='/'||url.pathname==='/open-drift'||/^\/drift\/[A-Za-z0-9_-]{32,64}$/.test(url.pathname)?'index.html':url.pathname.slice(1);
    check(Object.hasOwn(STATIC,file),'未找到 / Not found',404);
    res.setHeader('Content-Type',STATIC[file]);
    if(file==='index.html'){const qLang=url.searchParams.get('lang'),aLang=String(req.headers['accept-language']||'');const invLang=qLang==='zh'||qLang==='en'?qLang:(/^zh\b|^zh[-_]/i.test(aLang)?'zh':'en');sendPublic(req,res,STATIC[file],invitationPage(url.pathname,invLang));return}
    sendPublic(req,res,STATIC[file],readFileSync(resolve(root,file)),/\.(js|css|svg|png)$/.test(file)&&!url.search);
  }catch(e){
    if(!e.status)errorCount++;
    res.statusCode=e.status||500;
    res.setHeader('Content-Type','application/json;charset=utf-8');
    res.end(JSON.stringify({error:e.status?e.message:'服务器异常 / Server error'}));
    if(!e.status)console.error(e.message);
  }
});
const listenPort=Number(process.env.PORT||config.port);
server.listen(listenPort,'127.0.0.1',()=>console.log('Drifting World local test: http://127.0.0.1:'+server.address().port));
