// HiWow 部署侧真实邮件桥接：复用服务器腾讯云 SES（ap-hongkong）
// 凭证从 /etc/aadm-simple/ses.env 读取（640 root:www-data），不写入源码或日志。
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';

const ENV_FILE = process.env.HIWOW_SES_ENV || '/etc/aadm-simple/ses.env';
function creds() {
  try {
    const t = readFileSync(ENV_FILE, 'utf8');
    const g = (k) => (t.match(new RegExp('^' + k + '=(.*)$', 'm'))?.[1] || '').trim().replace(/^['"]|['"]$/g, '');
    const id = g('TENCENTCLOUD_SECRET_ID'), key = g('TENCENTCLOUD_SECRET_KEY'), from = g('HIWOW_FROM_EMAIL') || g('AADM_FROM_EMAIL');
    /* 2027-01-02：发件人优先用 HiWow 自己的地址（HIWOW_FROM_EMAIL=login@notify.hiwow.world），未配置才回退 AADM */
    /* 2027-01-02：HiWow 专用模板优先（HIWOW_SES_TEMPLATE_ID，写入 /etc/aadm-simple/ses.env）；未配置时暂回退旧共享模板 */
    const tpl = g('HIWOW_SES_TEMPLATE_ID') || g('AADM_SES_CODE_TEMPLATE_ID_ZH_HANS') || g('AADM_SES_CODE_TEMPLATE_ID');
    return id && key && from ? { id, key, from, tpl } : null;
  } catch { return null; }
}

export async function sendHiWowMail(email, code, kind = 'verify') {
  const c = creds();
  if (!c) throw new Error('SES credentials unavailable');
  const subject = kind === 'reset' ? 'HiWow | Password reset code' : 'HiWow | Verification code';
  const body = kind === 'reset'
    ? `HiWow password reset code: ${code}\nValid for 15 minutes. Do not share.`
    : `HiWow verification code: ${code}\nValid for 10 minutes. Do not share.`;
  const tpl = Number(c.tpl || 247910);
  const params = {
    FromEmailAddress: c.from, Destination: [email], Subject: subject, TriggerType: 1,
    Template: { TemplateID: tpl, TemplateData: JSON.stringify({ code }) },
  };
  const payload = JSON.stringify(params), ts = Math.floor(Date.now() / 1000), date = new Date(ts * 1000).toISOString().slice(0, 10);
  const h = (x) => crypto.createHash('sha256').update(x).digest('hex');
  const hm = (k, x) => crypto.createHmac('sha256', k).update(x).digest();
  const canonical = `POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:ses.tencentcloudapi.com\nx-tc-action:sendemail\n\ncontent-type;host;x-tc-action\n${h(payload)}`;
  const stringToSign = `TC3-HMAC-SHA256\n${ts}\n${date}/ses/tc3_request\n${h(canonical)}`;
  const sk = hm(hm(hm('TC3' + c.key, date), 'ses'), 'tc3_request');
  const sig = crypto.createHmac('sha256', sk).update(stringToSign).digest('hex');
  const auth = `TC3-HMAC-SHA256 Credential=${c.id}/${date}/ses/tc3_request, SignedHeaders=content-type;host;x-tc-action, Signature=${sig}`;
  const r = await fetch('https://ses.tencentcloudapi.com/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Host: 'ses.tencentcloudapi.com', Authorization: auth, 'X-TC-Action': 'SendEmail', 'X-TC-Region': 'ap-hongkong', 'X-TC-Timestamp': String(ts), 'X-TC-Version': '2020-10-02' },
    body: payload,
    signal: AbortSignal.timeout(10000),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.Response?.MessageId) throw new Error('SES ' + (d.Response?.Error?.Code || r.status));
  return true;
}
