document.querySelector('#legal-lang')?.addEventListener('click',()=>localStorage.setItem('drift-ui',location.pathname.startsWith('/zh')?'en':'zh'));
document.querySelector('#legal-close')?.addEventListener('click',()=>{location.href=location.pathname.startsWith('/zh')?'/zh':'/'});
