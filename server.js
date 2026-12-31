const express=require('express'),multer=require('multer'),crypto=require('crypto'),fs=require('fs'),path=require('path');
const {BOT_TOKEN,ADMIN_ID,PORT=3000,DATA_DIR='./data'}=process.env;
if(!BOT_TOKEN)throw new Error('Задайте BOT_TOKEN');
const UP=path.resolve(DATA_DIR,'uploads'),DB=path.resolve(DATA_DIR,'db.json');
fs.mkdirSync(UP,{recursive:true});
const db=fs.existsSync(DB)?JSON.parse(fs.readFileSync(DB)):{users:{},likes:{},chats:{},blocks:{},reports:[]};
const save=()=>{fs.writeFileSync(DB+'.tmp',JSON.stringify(db));fs.renameSync(DB+'.tmp',DB)};
const hmac=(k,d)=>crypto.createHmac('sha256',k).update(d).digest();
function auth(req,res,next){
  const p=new URLSearchParams(req.get('X-Init-Data')||''),hash=p.get('hash');p.delete('hash');
  const str=[...p].map(([k,v])=>k+'='+v).sort().join('\n');
  if(hash!==hmac(hmac('WebAppData',BOT_TOKEN),str).toString('hex')||Date.now()/1000-p.get('auth_date')>86400)
    return res.status(401).json({error:'Откройте приложение заново через Telegram'});
  req.tg=JSON.parse(p.get('user'));req.id=String(req.tg.id);next();
}
const notified={};
function tell(id,text){
  if(!id||Date.now()-notified[id]<60000)return;notified[id]=Date.now();
  fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:id,text})}).catch(()=>{});
}
const app=express();app.use(express.json());
app.use(express.static('public'));app.use('/u',express.static(UP));
app.use('/api',auth);
const key=(a,b)=>[a,b].sort().join('_');
const blocked=(a,b)=>db.blocks[a+'_'+b]||db.blocks[b+'_'+a];
const match=(a,b)=>db.likes[a+'_'+b]&&db.likes[b+'_'+a]&&!blocked(a,b);
const view=u=>({id:u.id,name:u.name,age:u.age,city:u.city,tags:u.tags,bio:u.bio,photo:u.photo});
app.get('/api/me',(req,res)=>res.json({me:db.users[req.id]||null,tg:req.tg}));
app.post('/api/profile',(req,res)=>{
  const s=(v,n)=>String(v||'').trim().slice(0,n),b=req.body,age=parseInt(b.age);
  if(!s(b.name,40)||!(age>=18&&age<100))return res.status(400).json({error:'Нужны имя и возраст от 18 лет'});
  db.users[req.id]={id:req.id,name:s(b.name,40),age,city:s(b.city,40),bio:s(b.bio,300),
    tags:(Array.isArray(b.tags)?b.tags:[]).slice(0,8).map(t=>s(t,20)),photo:req.tg.photo_url||'',username:req.tg.username||''};
  save();res.json({ok:1});
});
app.use('/api',(req,res,next)=>db.users[req.id]?next():res.status(403).json({error:'Сначала создайте профиль'}));
app.get('/api/people',(req,res)=>{
  const me=db.users[req.id],common=u=>u.tags.filter(t=>me.tags.includes(t));
  const all=Object.values(db.users).filter(u=>u.id!==req.id&&!blocked(req.id,u.id));
  res.json({
    feed:all.filter(u=>!db.likes[req.id+'_'+u.id]).map(u=>({...view(u),common:common(u)})).sort((a,b)=>b.common.length-a.common.length).slice(0,30),
    matches:all.filter(u=>match(req.id,u.id)).map(view)});
});
app.post('/api/like',(req,res)=>{
  const id=String(req.body.id);if(!db.users[id])return res.sendStatus(404);
  db.likes[req.id+'_'+id]=1;save();const m=!!match(req.id,id);
  tell(id,m?'🎉 У вас взаимная симпатия! Откройте приложение.':'💛 Вы кому-то понравились. Загляните в ленту!');
  res.json({match:m});
});
const EXT={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','audio/webm':'webm','audio/mp4':'m4a','audio/mpeg':'mp3','audio/ogg':'ogg','application/pdf':'pdf'};
const type=f=>f.mimetype.split(';')[0];
const upload=multer({limits:{fileSize:20e6},fileFilter:(r,f,cb)=>cb(null,!!EXT[type(f)]),
  storage:multer.diskStorage({destination:UP,filename:(r,f,cb)=>cb(null,crypto.randomBytes(16).toString('hex')+'.'+EXT[type(f)])})});
app.post('/api/upload',upload.single('file'),(req,res)=>req.file?res.json({url:'/u/'+req.file.filename}):res.status(400).json({error:'Этот формат не поддерживается'}));
app.get('/api/chat/:id',(req,res)=>match(req.id,req.params.id)?res.json(db.chats[key(req.id,req.params.id)]||[]):res.sendStatus(403));
app.post('/api/chat/:id',(req,res)=>{
  const to=req.params.id;let {type:t,value:v}=req.body;v=String(v||'').slice(0,2000);
  if(!match(req.id,to))return res.sendStatus(403);
  if(t==='contact'){v=db.users[req.id].username;if(!v)return res.status(400).json({error:'Добавьте username в настройках Telegram'})}
  else if(['photo','video','voice','circle','file'].includes(t)){if(!/^\/u\/[a-f0-9]{32}\.\w+$/.test(v))return res.sendStatus(400)}
  else if(!['text','sticker','gift'].includes(t)||!v.trim())return res.sendStatus(400);
  (db.chats[key(req.id,to)]||=[]).push({from:req.id,type:t,value:v,at:Date.now()});save();
  tell(to,`💬 Новое сообщение от ${db.users[req.id].name}`);res.json({ok:1});
});
app.post('/api/block',(req,res)=>{
  const id=String(req.body.id);db.blocks[req.id+'_'+id]=1;
  db.reports.push({from:req.id,on:id,at:Date.now()});save();
  tell(ADMIN_ID,`⚠️ Жалоба: ${req.id} на ${id}`);res.json({ok:1});
});
app.listen(PORT,()=>console.log('Запущено на порту '+PORT));
