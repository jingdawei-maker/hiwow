const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)],m=$('main'),brand=document.body.className,qs=new URLSearchParams(location.search)
let en=qs.get('lang')!=='zh'
const t=(a,b)=>en?b:a,h=x=>String(x??'').replace(/[<>&"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))

const logos={aadm:'/icon-192.png',hiwow:'/symbol.svg',deal:'/assets/dealseed-192.png'}
const brands={aadm:'AADM',hiwow:'HiWow',deal:'DealSeed'}
const save=(k,v)=>{try{sessionStorage.setItem(k,JSON.stringify(v))}catch{}}
const read=k=>{try{return JSON.parse(sessionStorage.getItem(k))}catch{return null}}
function head(){
 document.documentElement.lang=t('zh-CN','en')
 $('header').innerHTML=`<div><a class="word" href="${home()}"><img width="35" height="35" src="${logos[brand]}" alt="">${brands[brand]}</a><nav><a href="${home()}">${t('首页','Home')}</a><button id="language">${t('EN','中文')}</button></nav></div>`
 $('#language').onclick=()=>{let u=new URL(location.href);u.searchParams.set('lang',t('en','zh'));location.replace(u)}
}
const home=()=>brand==='hiwow'?t('/zh','/'):brand==='aadm'?'/?lang='+t('zh','en'):'/'
if(brand!=='hub')head()
function foot(){return `<footer><a href="${home()}">← ${brands[brand]} ${t('首页','home')}</a> · ${t('免费体验，无需注册','Free · No signup')}</footer>`}
let timer
function note(s){clearTimeout(timer);$('#notice').textContent=s;timer=setTimeout(()=>$('#notice').textContent='',3800)}
async function copy(s){
 try{await navigator.clipboard.writeText(s);note(t('复制好了','Copied'))}
 catch{prompt(t('复制下方内容','Copy below'),s)}
}
function download(blob,filename){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000)}

function topPage(){scrollTo(0,0);const a=$('h1');if(a){a.tabIndex=-1;a.focus({preventScroll:true})}}

const wiki='https://zh.wikisource.org/wiki/',jane='https://www.gutenberg.org/files/42078/42078-h/42078-h.htm'
const letters=[
 ['窗外的梅枝把月影筛得斑斑驳驳。我们肩并着肩，手拉着手，小声说话。那时，什么话没说过呢？','The plum branches sifted the moonlight outside. Shoulder to shoulder, hand in hand, we whispered. Was there anything we did not talk about?','窗外疏梅篩月影，依稀掩映，吾與汝並肩携手，低低切切，何事不語？','林觉民《与妻书》','Lin Juemin · To My Wife',wiki+'與妻書'],
 ['五六月里，我常躺在北窗下。凉风偶尔吹来那么一下，就觉得自己是上古时代的人了。','In the fifth and sixth months I lie by the north window. When a cool breeze comes through, I fancy myself a man of the ancient days.','常言五六月中，北窗下臥，遇涼風暫至，自謂是羲皇上人。','陶渊明《与子俨等疏》','Tao Yuanming · To My Sons',wiki+'與子儼等疏'],
 ['我在真州，家里人也都好。到底往南走，还是往北走，已经改了多少回主意了。碰到这样的事，又可叹，又可笑。','I am in Zhenzhou. We are all well. North or south? How many times have we changed our minds about the journey? It makes me sigh and laugh.','兄在真州，與一家亦健。行計南北，凡幾變矣。遭值如此，可嘆可笑。','苏轼《与子由二首》之一','Su Shi · To Ziyou',wiki+'與子由二首（之一）'],
 ['爱德华和弗兰克都出门去碰运气了。','Edward and Frank have both gone out to seek their fortunes.','Edward and Frank are both gone out to seek their fortunes;','简·奥斯汀，1796 年 8 月','Jane Austen · August 1796',jane],
 ['再过三个星期的今天，你就到伦敦了。我希望到时候天气好些。','Three weeks from today you will be in London. I hope you get better weather.','This day three weeks you are to be in London, and I wish you better weather;','简·奥斯汀，致卡桑德拉','Jane Austen · To Cassandra',jane],
 ['你走之后，我把那把坏椅子挪到窗边去了。现在谁来都坐它，倒也没有人再说它坏。','After you left I moved the broken chair to the window. Everyone sits in it now. No one says it is broken.'],
 ['你说城里杏子已经熟了。我刚才特意到后院看了看，竟有两颗黄的，都在邻居那一边。','You say the town apricots are ripe. I went into the yard to see. Two have turned yellow, both on the neighbour’s side.'],
 ['上次给你写信时还剩半截蜡烛。今日才知道，原来我有这么久没有坐到这张桌前了。','There was half a candle left when I last wrote to you. Only today did I realise how long it has been since I sat at this desk.'],
 ['我本想赶早船，偏偏送我的那个人起迟了。','I meant to catch the early boat, but the person seeing me off overslept.'],
 ['请把上封信里的星期四改成星期三。其余的，我今天读来，倒还都同意。','Please change Thursday in my last letter to Wednesday. Reading it today, I still agree with the rest.']
]
const shuffle=a=>{let x=[...a];for(let i=x.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[x[i],x[j]]=[x[j],x[i]]}return x}
function setRound(code){
 const u=new URL(location.href);u.searchParams.set('set',code);history.replaceState(null,'',u);return code
}
let edition=''
let code=qs.get('set')
if(!/^[0-9]{5}$/.test(code)||new Set(code).size!==5){
 const r=shuffle([0,1,2,3,4,5,6,7,8,9])
 while(r.slice(0,5).every(i=>i<5)||r.slice(0,5).every(i=>i>=5))r.splice(0,10,...shuffle(r))
 code=setRound(r.slice(0,5).join(''))
}
let game=read('game-'+code)||{picks:[],n:0}
const who=b=>b?t('真人','Human'): 'AI'
function score(i){return game.picks[i]===(+code[i]<5)}
function draw(){
 save('game-'+edition+code,game)
 const n=game.n,a=letters[+code[n]],revealed=n<game.picks.length,count=game.picks.filter((v,i)=>score(i)).length
 const marks=Array.from(code,(_,i)=>`<b class="${i<game.picks.length?score(i)?'hit':'miss':i===n?'now':''}">${i<game.picks.length?score(i)?'✓':'×':i+1}</b>`).join('')
 const msg=t(['再拆五封试试','细节观察员','来信侦探','读信高手','直觉敏锐','五封全中！'],['Try another five','Close observer','Letter detective','Sharp reader','Keen intuition','Perfect five!'])[count]
 const credits=i=>letters[i][2]?`<div><strong>${letters[i][en?4:3]}</strong><p class="source">${letters[i][2]}</p><a target="_blank" rel="noopener noreferrer" href="${letters[i][5]}">${t('核对原信','See original')} ↗</a></div>`:`<div>${edition?t('由火山方舟为本期创作，信中情节为虚构。','Written for this edition by Volcengine Ark. Fictional events.'):t('由 ChatGPT 为这场游戏创作，人物和经历都是虚构的。','Written for this game by ChatGPT. The events and characters are fictional.')}</div>`
 m.innerHTML=`<section class="letter-top"><span class="kicker">HIWOW　/　INBOX 05 ${edition?" · "+edition:""}</span><h1>${n===5?msg:t('这封信，谁写的？','Who wrote this letter?')}</h1><div class="marks">${marks}</div></section>`+(n<5?`<article class="letter" key="${n}"><div class="spread"><span class="kicker">${t('来信','LETTER')}　0${n+1} / 05</span><span class="stamp">✧</span></div>
 <blockquote>${h(a[en?1:0])}</blockquote>
 ${revealed?`<section class="verdict" aria-live="polite"><h2>${score(n)?t('猜对了','Correct'):t('猜错了','Not quite')} · ${t('原作者是','Written by')} ${who(+code[n]<5)}</h2>${credits(+code[n])}<button class="primary" id="next">${n===4?t('看我的成绩','See results'):t('拆下一封','Next letter')} →</button></section>`:`<div class="choices"><button data-answer="1"><span>☻</span> ${t('真人','Human')}</button><button data-answer="0"><span>✧</span> AI</button></div>`}</article>
 <p class="hint">${t('猜的是原作者。历史书信经 AI 翻译或转述，揭晓时附原文。','Guess the original author. Historic letters are adapted by AI. Originals appear after each guess.')}</p>`:`<article class="letter results"><div class="kicker">HIWOW　/　${t('猜中','SCORE')}</div><strong class="big">${count}<i> / 5</i></strong><div class="actions"><button id="pic" class="primary">${t('保存成绩卡','Save card')} ↓</button><button id="challenge">${t('复制同题链接','Copy challenge')}</button><button id="more">${t('再玩五封','Play again')}</button></div><p class="small">${t('把链接发给朋友，看看同样五封信，谁猜得准。','Share the link with a friend to play the same five letters.')}</p>
 <details><summary>${t('逐封回顾','Review all five')}</summary>${Array.from(code,(i,j)=>`<section><b>${score(j)?'✓':'×'}　0${j+1}　${who(+i<5)}</b><p>${h(letters[+i][en?1:0])}</p>${credits(+i)}</section>`).join('')}</details>
 <a class="quiet" href="${home()}">${t('回 HiWow 捡一只漂流瓶','Visit the HiWow bottle beach')} →</a></article>`)+foot()
 all('[data-answer]').forEach(b=>b.onclick=()=>{if(game.picks.length!==n)return;game.picks.push(b.dataset.answer==='1');draw()})
 if($('#next'))$('#next').onclick=()=>{game.n++;draw()}
 if($('#more')){
 $('#more').onclick=()=>{code=setRound(shuffle([0,1,2,3,4,5,6,7,8,9].filter(i=>!code.includes(String(i)))).join(''));game={picks:[],n:0};draw()}
 $('#challenge').onclick=()=>copy(location.origin+'/play?lang='+t('zh','en')+'&set='+code+(edition?'&day='+edition:''))
 $('#pic').onclick=()=>{
 const c=document.createElement('canvas');c.width=1080;c.height=1280;const ctx=c.getContext('2d')
 const g=ctx.createLinearGradient(0,0,920,1280);g.addColorStop(0,'#0b1935');g.addColorStop(1,'#176876');ctx.fillStyle=g;ctx.fillRect(0,0,1080,1280);ctx.textAlign='center'
 function label(txt,y,size,color){ctx.fillStyle=color;ctx.font='bold '+size+'px "PingFang SC", Arial';ctx.fillText(txt,540,y,970)}
 label('✧　HiWow　✧',170,60,'#8ef6ea');label(t('真人，还是 AI？','Human or AI?'),365,80,'white');label(count+' / 5',690,280,'#fff6db');label(Array.from(code,(_,i)=>score(i)?'✓':'×').join('　'),820,78,'#8ef6ea');label(msg,1010,70,'white');label(t('五封信，你能猜中几封？','Five letters. Can you beat me?'),1150,42,'#bfebff')
 c.toBlob(blob=>download(blob,'HiWow-'+count+'-of-5.png'))
 }
 }
 topPage()
}

async function initRound(){
 const day=qs.get('day')
 if(day||!qs.has('set')){
 try{
 const r=await fetch('/api/visitor-ai'+(day?'?day='+encodeURIComponent(day):''),{signal:AbortSignal.timeout(3300)})
 const data=await r.json()
 if(r.ok&&data.letters?.length===5&&data.day&&(!day||day===data.day)){
 edition=data.day
 letters.splice(5,5,...data.letters)
 const u=new URL(location.href);u.searchParams.set('day',edition);history.replaceState(null,'',u)
 game=read('game-'+edition+code)||{picks:[],n:0}
 }
 }catch{}
 if(day&&!edition){
 m.innerHTML='<article class="letter stack"><p>'+t('这期题目暂时取不到。请刷新重试，或开一局新题。','This edition is unavailable. Reload or play a new round.')+'</p><a href="/play?lang='+t('zh','en')+'">'+t('开一局新题','Play a new round')+' →</a></article>'
 return
 }
 }
 draw()
}
initRound()
