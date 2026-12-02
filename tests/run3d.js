const fs=require('fs');
const html=fs.readFileSync('/home/claude/santai-sports/index.html','utf8');
let code=html.split('<script type="module">')[1].split('</script>')[0].replace("import * as THREE from 'three';",'');
const noop=()=>{};
function fake(){ const f=function(){}; return new Proxy(f,{get:(t,k)=>{ if(k===Symbol.toPrimitive) return ()=>0; if(k in t) return t[k]; return fake();}, set:(t,k,v)=>{t[k]=v;return true;}, apply:()=>fake(), construct:()=>fake()}); }
const THREE=fake();
const ctx2d=new Proxy({},{get:(t,k)=>{ if(k==='measureText')return ()=>({width:50}); if(String(k).startsWith('create'))return ()=>({addColorStop:noop}); return t[k]!==undefined?t[k]:noop;}, set:(t,k,v)=>{t[k]=v;return true;}});
const L={};
const mk=id=>({id,classList:{add:noop,remove:noop,toggle:noop},addEventListener:(n,f)=>{L[id+'_'+n]=f},appendChild:noop,style:{},textContent:'',innerHTML:'',offsetWidth:1,getContext:()=>ctx2d});
const els={};
global.document={getElementById:id=>els[id]||(els[id]=mk(id)),querySelectorAll:()=>[],createElement:()=>({getContext:()=>ctx2d,width:0,height:0})};
global.window={innerWidth:800,innerHeight:500,devicePixelRatio:1,addEventListener:noop,matchMedia:()=>({matches:false})};
global.requestAnimationFrame=noop;
new Function('THREE','window','document','requestAnimationFrame',code)(THREE,global.window,global.document,noop);
const g=global.window.__game; let calls=0;
for(const auto of [false,true]) for(const diff of ['easy','normal','hard']){
 g.S.auto=auto; g.startMatch(diff); let f=0;
 while(g.S.state!=='over'&&f<90000){
  const s=g.sh;
  if(g.S.state==='serve'&&g.S.server==='p') g.doSwing(0.4);
  if(g.S.state==='rally'){
   if(!auto){ g.pl.x=Math.max(-3,Math.min(3,s.x-0.25)); }
   if(s.lastHit==='a'&&Math.hypot(s.x-(g.pl.x+0.25),s.y-1.5,s.z-(g.pl.z-0.3))<1.0) g.doSwing(Math.random()*2-1);
  }
  g.update(1/60); g.sync(1/60); f++;
  if(g.judges.some(j=>j.sigT>2.1)) calls++;
 }
 console.log(auto?'auto':'manual',diff,g.S.state,JSON.stringify(g.S.score),f);
}
console.log('line-judge call frames',calls);
// extra stats
let falls=0,trips=0,smashes=0,minSt=100;
g.S.auto=true; g.startMatch('normal'); let f=0, lastFall=0;
while(g.S.state!=='over'&&f<90000){
  const s=g.sh;
  if(g.S.state==='serve'&&g.S.server==='p') g.doSwing(0.4);
  if(g.S.state==='rally'&&s.lastHit==='a'&&Math.hypot(s.x-(g.pl.x+0.25),s.y-1.5,s.z-(g.pl.z-0.3))<1.0) g.doSwing(Math.random()*2-1);
  g.update(1/60); g.sync(1/60); f++;
  if(g.pl.fallT>0&&lastFall<=0) falls++; lastFall=g.pl.fallT;
  minSt=Math.min(minSt,g.pl.st);
  if(g.sh.kind==='smash'&&g.sh.live) smashes++;
  if(!isFinite(g.pl.x)||!isFinite(g.ai.x)) { console.log('NaN!'); break; }
}
console.log('stats', JSON.stringify(g.S.score), 'player falls', falls, 'min stamina', minSt.toFixed(1), 'smash frames', smashes);
