for(const form of document.querySelectorAll('[data-support]'))form.onsubmit=async e=>{
 e.preventDefault()
 const zh=document.documentElement.lang.startsWith('zh'),status=form.querySelector('[role=status]'),submit=form.querySelector('button')
 if(submit.disabled)return
 submit.disabled=true
 status.textContent=zh?'正在提交…':'Sending…'
 try{
 const r=await fetch(form.action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))})
 const data=await r.json()
 if(!r.ok||!data.ref)throw Error()
 status.textContent=(zh?'已收到，请保留编号 ':'Message received. Reference ')+data.ref
 form.reset()
 }catch{status.textContent=zh?'提交未成功，请核对留言和邮箱后重试。':'Could not send. Check your message and email, then retry.'}
 finally{submit.disabled=false}
}
