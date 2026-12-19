const Engine = (()=>{
const uid=()=>crypto.randomUUID().replaceAll('-','')
const roles=['Чтение','Подача','Розлив','Упаковка','Все узлы']
const specs={pump:[1,101,'Насос',0,1],target:[1,102,'Уровень',20,90],fill:[2,201,'Дозатор',0,1],speed:[2,202,'Темп',1,3],pack:[3,301,'Укладчик',0,1],belt:[3,302,'Конвейер',0,1],batch:[2,201,'Пуск и темп',1,3]}
const fresh=()=>({room:uid(),owner:uid(),users:[],events:[],count:0,alerts:0,locked:false,hist:[56],last:Date.now(),s:{level:56,pump:1,target:75,fill:1,speed:2,pack:1,belt:1,queue:6,boxes:0,jam:false,order:0,goal:0,done:false,produced:0}})
const host={name:'Ведущий',id:'ПУ-00',role:4}
function record(r,u,c,msg,status='Система',time=Date.now()){
 r.events.unshift([++r.count,new Date(time+10800000).toISOString().slice(11,19),u.id,u.name,c,msg,status])
 if(status==='Тревога')r.alerts++
 if(r.events.length>1000)r.events.pop()
}
function tick(r,now){
 let s=r.s,n=Math.floor((now-r.last)/1000)
 if(n>0)r.last+=n*1000
 for(let j=Math.min(n,21600);j>0;j--){
  if(s.pump&&s.level<s.target)s.level=Math.min(s.target,s.level+5)
  if(s.belt&&!s.jam){
   if(s.pack&&s.queue>=6){s.boxes++;s.queue-=6}
   if(s.fill){let a=Math.min(s.speed,Math.floor(s.level/2),12-s.queue);s.level-=a*2;s.queue+=a;s.produced+=a}
  }
  if(s.goal&&!s.done&&s.boxes>=s.goal){s.done=true;record(r,host,'Задание','Партия из 10 коробок готова','Норма',r.last-1000*(j-1))}
  if(j<=60)r.hist.push(s.level)
 }
 r.hist=r.hist.slice(-60)
}
function state(s){
 let reason=s.jam?'Затор на выходе':!s.belt?'Конвейер остановлен':!s.pack&&s.queue>=12?'Буфер заполнен':!s.fill?'Дозатор выключен':s.level<2?'Нет сырья':!s.pack?'Укладчик отключён':!s.pump?'Расход запаса':'Штатная работа'
 return {...s,reason}
}
function command(r,u,a,v){
 let s=r.s,msg,cmd,bad=false
 if(a==='read'){
  cmd='0x03 · R100 / 200 / 300';msg='Запас '+s.level+'% · Буфер '+s.queue+' · Коробок '+s.boxes
 }else{
  const [area,reg,title,min,max]=specs[a]
  if(!Number.isSafeInteger(v))return
  cmd=(a==='batch'?'0x10 · R201–202':'0x06 · R'+reg)+' · '+title+' → '+v
  if(![area,4].includes(u.role)){bad=true;msg='Нет прав · '+roles[area]}
  else if(v<min||v>max){bad=true;msg=a==='batch'?'R202 · превышен лимит 180 бут/мин':'Вне лимита '+min+'–'+max}
  else if(a==='batch'){s.fill=1;s.speed=v;msg='Розлив · '+v*60+' бут/мин'}
  else{s[a]=v;msg=title+' · '+(max===1?(v?'ВКЛ':'ВЫКЛ'):v)}
 }
 if(u!==host)Object.assign(u,{bad,note:msg})
 record(r,u,cmd,msg,bad?'Тревога':'Норма')
}
function processRoom(r,b,now){
 const {act:a,key,value:v,id}=b,admin=key===r.owner,s=r.s
 let u=r.users.find(x=>x.key===key)
 if(!admin&&!u){
  if(a!=='join')return {join:true,locked:r.locked}
  const name=typeof b.name==='string'?b.name.trim().replace(/\s+/g,' '):''
  if(!name||name.length>20)return {error:'Введите имя до 20 символов'}
  if(r.locked||r.users.length>=40)return {error:'Вход закрыт'}
  u={key:uid(),id:'АРМ-'+String(r.users.length+1).padStart(2,'0'),role:0,name,blocked:false,bad:false,note:'Вы подключились'}
  r.users.push(u);record(r,u,'Вход','Наблюдатель')
 }
 tick(r,now)
 if(admin){
  if(a==='lock')r.locked=!r.locked
  if(a==='order'){s.order=s.boxes;s.goal=s.boxes+10;s.done=false;record(r,host,'Задание','Собрать 10 коробок')}
  if(a==='jam'){s.jam=!s.jam;record(r,host,'Линия',s.jam?'Затор':'Затор устранён',s.jam?'Сбой':'Норма')}
  if(a==='restore'){Object.assign(s,{pump:1,target:75,fill:1,speed:2,pack:1,belt:1,jam:false});record(r,host,'Линия','Штатные настройки')}
  if(a==='role'||a==='block'){
   let t=r.users.find(x=>x.id===id)
   if(!t)return {error:'Нет участника'}
   if(a==='block'){t.blocked=!t.blocked;record(r,t,'Доступ',t.blocked?'Сеанс заблокирован':'Доступ восстановлен')}
   else if(Number.isInteger(v)&&roles[v]){t.role=v;record(r,t,'Права',roles[v])}
  }
 }else{
  if(u.blocked)return {blocked:true,id:u.id}
  if(!u.seen||now-u.seen>12000)u.seen=now
 }
 if(a==='read'||Object.hasOwn(specs,a))command(r,admin?host:u,a,v)
 if(!admin)return {...state(s),...u}
 return {...state(s),room:r.room,admin:true,locked:r.locked,count:r.count,alerts:r.alerts,hist:r.hist,events:r.events.slice(0,a==='export'?1000:100),users:r.users.map(({key,...t})=>({...t,online:now-t.seen<25000}))}
}

return {fresh,processRoom,state,tick,roles,specs};
})();
