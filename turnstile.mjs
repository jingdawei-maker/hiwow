// Cloudflare Turnstile, international endpoint. Test credentials never grant a real identity.
import{readFileSync}from'node:fs';
import{fileURLToPath}from'node:url';
import{config}from'./db.mjs';
const envFile=(()=>{try{return readFileSync(fileURLToPath(new URL('./.env',import.meta.url)),'utf8')}catch{return ''}})();
function setting(key){const v=process.env[key];if(v)return v.trim();const m=envFile.match(new RegExp('^'+key+'=(.+)$','m'));return m?m[1].trim().replace(/^['"]|['"]$/g,''):''}
const isolated=!!(config.testMode&&process.env.BOTTLE_DATA&&process.env.BOTTLE_SYNTHETIC_FIXTURES==='1'&&process.env.BOTTLE_AI_DISABLED==='1');
const requestedTest=process.env.HIWOW_TURNSTILE_TEST==='1';
const testMode=requestedTest&&isolated;
const failure=testMode&&process.env.HIWOW_TURNSTILE_TEST_SCENARIO==='fail';
const sitekey=testMode?(failure?'2x00000000000000000000AB':'1x00000000000000000000AA'):setting('HIWOW_TURNSTILE_SITEKEY');
const secret=testMode?(failure?'2x0000000000000000000000000000000AA':'1x0000000000000000000000000000000AA'):setting('HIWOW_TURNSTILE_SECRET_KEY');
const hostname=setting('HIWOW_TURNSTILE_HOSTNAME').toLowerCase();
const dummy=k=>/^[123]x0{12,}/.test(k);
const realMode=!isolated&&!requestedTest&&!!sitekey&&!!secret&&!dummy(sitekey)&&!dummy(secret)&&(['localhost','127.0.0.1'].includes(hostname)||/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i.test(hostname));
const available=config.identityVerification?.turnstileEnabled===true&&(testMode||realMode);
export const turnstile=Object.freeze({available,mode:available?(testMode?'official_test':'live'):'unconfigured',sitekey:available?sitekey:null,source:'cloudflare_turnstile',level:'anti_bot_challenge_only'});
export async function verifyTurnstile(token,nonce){
 if(!available)throw Error('Turnstile is not configured');
 const body=new URLSearchParams({secret,response:token});
 const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body,signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('Provider unavailable');
 const result=await r.json();
 // Official dummy keys have artificial hostname/action/cdata; all such results remain TEST ONLY.
 if(testMode)return{passed:result.success===true,mode:'official_test'};
 const passed=result.success===true&&String(result.hostname||'').toLowerCase()===hostname&&result.action==='hiwow_human'&&result.cdata===nonce;
 return{passed,mode:'live'};
}
