// hCaptcha: dedicated Human-or-AI admission challenge for HiWow.
const sitekey=(process.env.HIWOW_HCAPTCHA_SITEKEY||"").trim();
const secret=(process.env.HIWOW_HCAPTCHA_SECRET||"").trim();
const hostname=(process.env.HIWOW_HCAPTCHA_HOSTNAME||"hiwow.world").trim().toLowerCase();
const available=!!sitekey&&!!secret;
export const hcaptcha=Object.freeze({available,sitekey,source:"hcaptcha",level:"human_challenge",hostname});
export async function verifyHCaptcha(token,remoteip){
 if(!available)throw Error("hCaptcha is not configured");
 const body=new URLSearchParams({secret,response:token});
 if(remoteip)body.set("remoteip",remoteip);
 const r=await fetch("https://api.hcaptcha.com/siteverify",{method:"POST",body,signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error("Provider unavailable");
 const result=await r.json();
 const passed=result.success===true&&(!result.hostname||String(result.hostname).toLowerCase()===hostname);
 return {passed,errorCodes:result["error-codes"]||[],hostname:result.hostname||null};
}
