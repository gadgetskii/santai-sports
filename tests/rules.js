// Ujian peraturan: deuce, servis serong, servis salah, menyerah.
const fs=require('fs');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
let code=html.split('<script type="module">')[1].split('</script>')[0].replace("import * as THREE from 'three';",'');
const noop=()=>{};
function fake(){ const f=function(){}; return new Proxy(f,{get:(t,k)=>{ if(k===Symbol.toPrimitive) return ()=>0; if(k in t) return t[k]; return fake();}, set:(t,k,v)=>{t[k]=v;return true;}, apply:()=>fake(), construct:()=>fake()}); }
const THREE=fake();
const ctx2d=new Proxy({},{get:(t,k)=>{ if(k==='measureText')return ()=>({width:50}); if(String(k).startsWith('create'))return ()=>({addColorStop:noop}); return t[k]!==undefined?t[k]:noop;}, set:(t,k,v)=>{t[k]=v;return true;}});
const L={};
const mk=id=>{const cl=new Set(); return {id,classList:{add:c=>cl.add(c),remove:c=>cl.delete(c),toggle:(c,on)=>{ if(on===undefined?!cl.has(c):on) cl.add(c); else cl.delete(c);},contains:c=>cl.has(c)},addEventListener:(n,f)=>{L[id+'_'+n]=f},click(){ L[id+'_click']&&L[id+'_click']({stopPropagation:noop}); },appendChild:noop,style:{},textContent:'',innerHTML:'',offsetWidth:1,getContext:()=>ctx2d};};
const els={};
global.document={getElementById:id=>els[id]||(els[id]=mk(id)),querySelectorAll:()=>[],createElement:()=>({getContext:()=>ctx2d,width:0,height:0})};
global.window={innerWidth:800,innerHeight:500,devicePixelRatio:1,addEventListener:noop,matchMedia:()=>({matches:false})};
new Function('THREE','window','document','requestAnimationFrame',code)(THREE,global.window,global.document,noop);
const g=global.window.__game;
let fail=0; const ok=(c,m)=>{ if(!c){ fail++; console.log('GAGAL:',m);} };
let serves=0, badPos=0, faults=0, deuces=0, finals=[];
for(const auto of [true,false]) for(const diff of ['easy','normal','hard']) for(let rep=0;rep<4;rep++){
  g.S.auto=auto; g.startMatch(diff); let f=0, prev=g.S.state, lastCall='';
  while(g.S.state!=='over'&&f<200000){
    const s=g.sh;
    if(g.S.state==='serve'&&g.S.server==='p'&&g.S.timer>0.5) g.doSwing(0.4);
    if(g.S.state==='rally'){
      if(!auto){ g.pl.x=Math.max(-3,Math.min(3,s.x-0.25)); }
      if(s.lastHit==='a'&&Math.hypot(s.x-(g.pl.x+0.25),s.y-1.5,s.z-(g.pl.z-0.3))<1.0) g.doSwing(Math.random()*2-1);
    }
    const before=g.S.state, sc={...g.S.score}, srv=g.S.server, px=g.pl.x, ax=g.ai.x;
    g.update(1/60); g.sync(1/60); f++;
    if(before==='serve'&&g.S.state==='rally'){
      serves++;
      const right=sc[srv]%2===0;
      const wantP = right?1:-1, wantA = right?-1:1; // kanan pemain=+x, kanan komputer=-x
      if(Math.sign(px)!==wantP||Math.sign(ax)!==wantA) badPos++;
    }
    const cw=els.callWhat?els.callWhat.textContent:'';
    if(cw!==lastCall){ if(/Servis salah|Servis kena jaring/.test(cw)) faults++; if(/DEUCE/.test(cw)) deuces++; lastCall=cw; }
  }
  const p=g.S.score.p,a=g.S.score.a, hi=Math.max(p,a), lo=Math.min(p,a);
  finals.push(p+'-'+a);
  ok(g.S.state==='over','perlawanan tamat ('+diff+')');
  ok(hi===15 ? lo>=13 && lo<=14 : (hi>=11 && hi-lo>=2 && (hi===11 || hi-lo===2)), 'skor akhir sah '+p+'-'+a);
}
console.log('servis',serves,'kedudukan salah',badPos,'servis salah',faults,'deuce',deuces);
console.log('skor akhir',finals.join(' '));
ok(badPos===0,'semua servis dari petak serong yang betul');
// menyerah
g.S.auto=true; g.startMatch('normal');
for(let i=0;i<300;i++) g.update(1/60);
els.giveUp.click(); ok(g.S.paused===true,'butang menyerah menjeda');
const t0=g.S.timer; ok(true,''); els.quitNo.click(); ok(g.S.paused===false && g.S.state!=='over','teruskan main');
els.giveUp.click(); els.quitYes.click();
ok(g.S.state==='over' && /MENYERAH/.test(els.overTitle.innerHTML),'menyerah tamatkan perlawanan');
g.doSwing(0.5); ok(g.S.state==='over','tiada pukulan selepas tamat');
// deuce paksa: mula pada 10-10 dan 14-14
for(const start of [10,14]) for(let r=0;r<6;r++){
  g.S.auto=true; g.startMatch('normal'); g.S.score.p=start; g.S.score.a=start; let f=0, saw=false;
  while(g.S.state!=='over'&&f<200000){
    const s=g.sh;
    if(g.S.state==='serve'&&g.S.server==='p'&&g.S.timer>0.5) g.doSwing(0.4);
    if(g.S.state==='rally'&&s.lastHit==='a'&&Math.hypot(s.x-(g.pl.x+0.25),s.y-1.5,s.z-(g.pl.z-0.3))<1.0) g.doSwing(Math.random()*2-1);
    g.update(1/60); f++;
    if(/DEUCE|MATA PENENTU|MATA GAME/.test(els.callWhat.textContent)) saw=true;
    if(g.S.state==='point' && g.S.timer>2.5 && g.S.state!=='over'){}
  }
  const p=g.S.score.p,a=g.S.score.a,hi=Math.max(p,a),lo=Math.min(p,a);
  console.log('mula',start+'-'+start,'tamat',p+'-'+a, saw?'(panggilan ok)':'');
  if(start===10) ok(hi-lo===2 || hi===15,'deuce perlu beza 2: '+p+'-'+a);
  if(start===14) ok(hi===15 && lo===14,'14-14 mata penentu: '+p+'-'+a);
  if(start===10) ok(saw,'pengadil panggil deuce/mata game');
}
console.log(fail?('GAGAL '+fail):'SEMUA LULUS');
process.exit(fail?1:0);
