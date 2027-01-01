// 火山方舟（Volcengine Ark）适配层：内容审核 + 翻译。
// 密钥优先取环境变量 ARK_API_KEY，其次取本目录 .env 文件（不入库、不对外返回）。
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {config} from './db.mjs';

function loadKey(){
  if(process.env.BOTTLE_AI_DISABLED==='1') return '';
  if(process.env.ARK_API_KEY) return process.env.ARK_API_KEY.trim();
  try{
    const env=readFileSync(fileURLToPath(new URL('./.env',import.meta.url)),'utf8');
    const m=env.match(/^ARK_API_KEY=(.+)$/m);
    if(m) return m[1].trim().replace(/^['"]|['"]$/g,'');
  }catch{}
  return '';
}
const key=loadKey();
const cfg=config.ai||{};
export const ai={
  enabled:!!(cfg.enabled!==false&&key),
  moderation:!!(cfg.enabled!==false&&key&&cfg.moderation!==false),
  translation:!!(cfg.enabled!==false&&key&&cfg.translation!==false),
  model:process.env.ARK_MODEL||cfg.model||'doubao-seed-2-1-lite-260915',
  base:(process.env.ARK_BASE_URL||cfg.baseUrl||'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/,''),
};

async function chat(messages,{maxTokens=600,temperature=0.2,timeout=25000}={}){
  if(!ai.enabled) throw Object.assign(new Error('AI service not configured'),{status:503});
  const r=await fetch(ai.base+'/chat/completions',{
    method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
    signal:AbortSignal.timeout(timeout),
    body:JSON.stringify({model:ai.model,messages,max_tokens:maxTokens,temperature,thinking:{type:'disabled'}}),
  });
  if(!r.ok){const t=await r.text().catch(()=>'');throw Error('Ark '+r.status+' '+t.slice(0,200))}
  const j=await r.json();
  return String(j.choices?.[0]?.message?.content||'').trim();
}
function parseJSON(s){const m=s.match(/\{[\s\S]*\}/);if(!m)return null;try{return JSON.parse(m[0])}catch{return null}}

const MODERATION_PROMPT=`你是国际匿名书信社区 HiWow 的内容审核员。阅读用户提交的“公开漂流瓶”或“私人回信”，判断它能否不经过人工直接放行。
只输出一个 JSON，不要任何解释：{"verdict":"allow|review|block","reason":"不超过20个字的中文理由"}
判定标准：
- block：涉及未成年人的性内容或性暗示；宣扬或威胁实施暴力、恐怖主义；诈骗、钓鱼、广告引流、赌博、毒品交易；泄露他人隐私（住址、电话、身份证号、银行账号、真实姓名加联系方式）；针对个人或群体的仇恨与骚扰。
- review：当前语境下表达清晰、具体的自伤或自杀意图或方法（需人工跟进并附求助资源）；确实无法确定是否违规的边界内容。
- allow：日常心情、问题、故事、文学创作、哲学与诗意表达、正常交流；包括负面情绪但无当下自伤计划的倾诉；对长远未来的假设与感慨（如「一百年以后我不在了」「替我好好爱这个世界」）、思念、祝福、告别语境，只要没有当下自伤或自杀意图，一律 allow；包含外语、方言、表情符号或 AI 声明。
只返回 JSON。`;

export async function moderate(text,{kind='bottle',language=''}={}){
  if(!ai.moderation) return {verdict:'review',reason:'AI 审核未配置',unavailable:true};
  try{
    const out=await chat([
      {role:'system',content:MODERATION_PROMPT},
      {role:'user',content:`类型：${kind==='letter'?'私人回信':'公开漂流瓶'}\n语言：${language||'unknown'}\n---\n${String(text).slice(0,6000)}`},
    ],{maxTokens:100,temperature:0,timeout:7000});
    const d=parseJSON(out)||{};
    const verdict=['allow','review','block'].includes(d.verdict)?d.verdict:'review';
    return {verdict,reason:String(d.reason||'').slice(0,120)||'AI 审核',raw:out.slice(0,200)};
  }catch(e){
    console.error('moderate failed:',e.message);
    return {verdict:'review',reason:'AI 审核暂时不可用，转人工复核',unavailable:true};
  }
}

const LANG_NAMES={zh:'简体中文',en:'English',ja:'日本語',es:'Español',fr:'Français',de:'Deutsch'};
export async function translate(text,lang){
  if(!ai.translation) throw Object.assign(new Error('翻译服务未配置 / Translation unavailable'),{status:503});
  const out=await chat([
    {role:'system',content:`你是文学译者。把用户给出的信件翻译成${LANG_NAMES[lang]||lang}，保留原文语气、分段和表情符号。只输出译文，不要解释，不要加引号。`},
    {role:'user',content:String(text).slice(0,8000)},
  ],{maxTokens:3000,temperature:0.2,timeout:30000});
  if(!out) throw Error('empty translation');
  return out;
}

// Relaxed local fallback: only clearly unsafe or soliciting content is blocked.
// Everything else is allowed so AI moderation never stalls on a missing human admin.
const BLOCK_RULES=[
  ['联系方式/引流',/(?:加我(?:微信|QQ|qq)|私信我|联系我(?:微信|QQ|电话)|wechat me|dm me|contact me at)/i],
  ['邮箱地址',/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/],
  ['手机号',/(?:^|\D)1[3-9]\d{9}(?:\D|$)/],
  ['身份证/银行卡号',/(?:^|\D)\d{17}[\dXx](?:\D|$)|(?:^|\D)\d{16,19}(?:\D|$)/],
  ['外部链接/域名',/https?:\/\/|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|cn|io|xyz|top|app|ai|me|cc|co|link)\b/i],
  ['违法违规内容',/(?:未成年人.{0,12}(?:性|色情|裸露)|贩卖毒品|吸毒|赌博网站|博彩平台|诈骗教程|钓鱼链接|制作炸弹|恐怖袭击)/i],
];
export function quickLocalCheck(text){
  const s=String(text||'').slice(0,6000);
  for(const [reason,re] of BLOCK_RULES)if(re.test(s))return {verdict:'block',reason};
  return {verdict:'allow',reason:'无明确违规要素'};
}

export {chat};
