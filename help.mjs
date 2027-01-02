import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {openSync,closeSync} from 'node:fs'

export function helpForm(zh){
 return `<div class="site-help"><p>${zh?'仅供运营团队处理站点问题。留言和可选回复邮箱会存放在本站后台，不会公开。请勿填写密码、验证码或付款资料。':'Your message and optional reply email are stored privately for site support. Do not include passwords, verification codes or payment information.'}</p>
 <form class="stack" data-support method="post" action="/api/site-help">
 <label>${zh?'问题说明':'How can we help?'}<textarea required minlength="5" maxlength="1500" name="message" rows="5"></textarea></label>
 <label>${zh?'回复邮箱（选填）':'Reply email (optional)'}<input type="email" autocomplete="email" maxlength="200" name="email"></label>
 <button type="submit" class="primary btn">${zh?'提交留言':'Send message'}</button>
 <p role="status" aria-live="polite"></p></form></div><script defer src="/site-help.js?v=1"></script>`
}
let inbox
export async function acceptHelp(req,res,dir,origin){
 const reply=(status,body={})=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Robots-Tag':'noindex'});res.end(JSON.stringify(body))}
 if(req.method!=='POST'||req.headers.origin!==origin||!/^application\/json\b/i.test(req.headers['content-type']||''))return reply(400)
 try{
  let bytes=0,chunks=[]
  for await(const chunk of req){bytes+=chunk.length;if(bytes>9000)return reply(413);chunks.push(chunk)}
  let data
  try{data=JSON.parse(Buffer.concat(chunks).toString())}catch{return reply(400)}
  const message=typeof data?.message==='string'?data.message.trim():''
  const email=typeof data?.email==='string'?data.email.trim():''
  if(message.length<5||message.length>1500||email.length>200||email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply(422)
  if(!inbox){
   const file=join(dir,'site-help.sqlite')
   closeSync(openSync(file,'a',0o600))
   const conn=new DatabaseSync(file)
   conn.exec('CREATE TABLE IF NOT EXISTS tickets(ref TEXT PRIMARY KEY,created INTEGER NOT NULL,message TEXT NOT NULL,email TEXT NOT NULL);CREATE INDEX IF NOT EXISTS by_time ON tickets(created)')
   inbox=conn
  }
  const now=Date.now()
  if(inbox.prepare('SELECT COUNT(*) n FROM tickets WHERE created>?').get(now-60000).n>=30)return reply(429)
  const existing=inbox.prepare('SELECT ref FROM tickets WHERE created>? AND message=? AND email=?').get(now-120000,message,email)
  if(existing)return reply(200,{ref:existing.ref})
  const ref=randomUUID().slice(0,13).toUpperCase()
  inbox.prepare('INSERT INTO tickets VALUES(?,?,?,?)').run(ref,now,message,email)
  return reply(201,{ref})
 }catch{return reply(503)}
}
