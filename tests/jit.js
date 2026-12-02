// measure jitter: count direction reversals of velocity and run-blend flicker, old vs new
const fs=require('fs');
function load(file){
 const html=fs.readFileSync(file,'utf8');
 let code=html.split('<script type="module">')[1].split('</script>')[0].replace("import * as THREE from 'three';",'');
 const noop=()=>{};
 function fake(){ const f=function(){}; return new Proxy(f,{get:(t,k)=>{ if(k===Symbol.toPrimitive) return ()=>0; if(k in t) return t[k]; return fake();}, set:(t,k,v)=>{t[k]=v;return true;}, apply:()=>fake(), construct:()=>fake()}); }
 const ctx2d=new Proxy({},{get:(t,k)=>{ if(k==='measureText')return ()=>({width:50}); if(String(k).startsWith('create'))return ()=>({addColorStop:noop}); return t[k]!==undefined?t[k]:noop;}, set:(t,k,v)=>{t[k]=v;return true;}});
 const els={}; const mk=id=>({id,classList:{add:noop,remove:noop,toggle:noop},addEventListener:noop,appendChild:noop,style:{},textContent:'',offsetWidth:1,getContext:()=>ctx2d});
 const doc={getElementById:id=>els[id]||(els[id]=mk(id)),querySelectorAll:()=>[],createElement:()=>({getContext:()=>ctx2d})};
 const win={innerWidth:400,innerHeight:800,addEventListener:noop,matchMedia:()=>({matches:true})};
 new Function('THREE','window','document','requestAnimationFrame',code)(fake(),win,doc,noop);
 return win.__game;
}
for (const f of ['/home/claude/badminton/v4-3d-backup.html','/home/claude/santai-sports/index.html']){
 const g=load(f); g.S.auto=true; g.startMatch('normal');
 let px=g.pl.x,pz=g.pl.z,pvx=0,pvz=0,flips=0,jerk=0,n=0;
 for(let i=0;i<60*90;i++){
  const s=g.sh; if(g.S.state==='serve'&&g.S.server==='p') g.doSwing(0.3);
  if(g.S.state==='rally'&&s.lastHit==='a'&&Math.hypot(s.x-(g.pl.x+0.25),s.y-1.5,s.z-(g.pl.z-0.3))<1.0) g.doSwing(0);
  // simulate uneven phone frame times
  const dt = (i%3===0)?1/40:1/60;
  g.update(dt); g.sync(dt);
  if(g.S.state!=='rally'){px=g.pl.x;pz=g.pl.z;pvx=pvz=0;continue;}
  const vx=(g.pl.x-px)/dt, vz=(g.pl.z-pz)/dt; px=g.pl.x; pz=g.pl.z;
  if(vx*pvx<-0.01||vz*pvz<-0.01) flips++;
  jerk+=Math.hypot(vx-pvx,vz-pvz); n++; pvx=vx; pvz=vz;
 }
 console.log(f.split('/').pop(),'direction flips',flips,'avg velocity change per frame',(jerk/n).toFixed(3));
}
