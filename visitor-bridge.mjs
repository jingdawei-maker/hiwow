import http from 'node:http'
import {isIP} from 'node:net'
export async function visitorAI(req,res,site,url){
 const send=(status,obj)=>{
  if(res.writableEnded)return
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex'})
  res.end(JSON.stringify(obj))
 }
 try{
  const daily=site==='game', headers={}
  let body=''
  if(daily){
   if(req.method!=='GET')return send(405,{})
   const date=url.searchParams.get('day')
   if(date&&!/^\d{4}-\d{2}-\d{2}$/.test(date))return send(400,{})
   if(date)headers['x-edition']=date
  }else{
   if(req.method!=='POST'||req.headers.origin!=='https://aadm.work'||!req.headers['content-type']?.startsWith('application/json'))return send(403,{})
   if(!(+req.headers['content-length']>0&&+req.headers['content-length']<14000))return send(413,{})
   req.setEncoding('utf8')
   for await(const chunk of req){body+=chunk;if(body.length>14000)return send(413,{})}
   const real=String(req.headers['x-real-ip']||req.headers['x-forwarded-for']||'').split(',').at(-1).trim()
   headers['x-visitor']=isIP(real)?real:req.socket.remoteAddress
   headers['content-type']='application/json'
  }
  const client=http.request({method:daily?'GET':'POST',socketPath:'/run/visitor-ark.sock',path:'/'+site,headers,agent:false,signal:AbortSignal.timeout(daily?1800:18000)},r=>{
   let data='';r.setEncoding('utf8');r.on('data',part=>data+=part)
   r.on('error',()=>send(503,{}))
   r.on('end',()=>{try{send(r.statusCode,JSON.parse(data))}catch{send(503,{})}})
  })
  client.on('error',()=>send(503,{}))
  client.end(body)
 }catch{send(503,{})}
}
