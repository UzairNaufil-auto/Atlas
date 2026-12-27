// The Atlas orb. Based on the original "Atlas Orb v2" sketch; colours follow
// UZU_BUILDZ and its state comes from what the harness is really doing.
'use strict';
const CFG = {
  quality: 'med',
  particleCounts: { low: 180, med: 280, high: 400 },
  rotation: { base: 0.0014, active: 0.0020 },
  curl: { base: 0.007 },
  damping: { lat: 0.74, lon: 0.74 },
  transition: { sec: 0.55 },
  // idle, thinking, tool running, waiting for permission, replying
  glow: { idle: 0.07, think: 0.18, tool: 0.24, approval: 0.42, speak: 0.36 },
  burst: { idle: 3, think: 8, tool: 12, approval: 6, speak: 24 },
  wave: { speed: 2.8, decay: 1.6, lift: 34, count: 6, minAmp: 0.08 },
};
const isThinking = (s) => s === 'think' || s === 'tool';

const cv = document.getElementById('orb');
const ctx = cv.getContext('2d');
let W, H, cx, cy, SR;
// Fills the window; the sphere is centred a little above the middle.
function resize() {
  W = window.innerWidth; H = window.innerHeight;
  cv.width = W; cv.height = H;
  cx = W / 2; cy = H * 0.44; SR = Math.min(W, H) * 0.27;
}
resize();
window.addEventListener('resize', resize);

// ── SIMPLEX NOISE ─────────────────────────────────────────────────
const _p=(()=>{const a=[...Array(256)].map((_,i)=>i);for(let i=255;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;})();
const P=new Uint8Array(512);for(let i=0;i<512;i++)P[i]=_p[i&255];
const F2=0.5*(Math.sqrt(3)-1),G2=(3-Math.sqrt(3))/6;
const GV=[[1,1],[-1,1],[1,-1],[-1,-1],[1,0],[-1,0],[0,1],[0,-1]];
function sn(x,y){
  const s=(x+y)*F2,i=Math.floor(x+s),j=Math.floor(y+s);
  const t=(i+j)*G2,x0=x-(i-t),y0=y-(j-t);
  const i1=x0>y0?1:0,j1=x0>y0?0:1;
  const x1=x0-i1+G2,y1=y0-j1+G2,x2=x0-1+2*G2,y2=y0-1+2*G2;
  const ii=i&255,jj=j&255;
  const g0=P[ii+P[jj]]%8,g1=P[ii+i1+P[jj+j1]]%8,g2i=P[ii+1+P[jj+1]]%8;
  let n=0,t0=0.5-x0*x0-y0*y0,t1=0.5-x1*x1-y1*y1,t2=0.5-x2*x2-y2*y2;
  if(t0>=0){t0*=t0;n+=t0*t0*(GV[g0][0]*x0+GV[g0][1]*y0);}
  if(t1>=0){t1*=t1;n+=t1*t1*(GV[g1][0]*x1+GV[g1][1]*y1);}
  if(t2>=0){t2*=t2;n+=t2*t2*(GV[g2i][0]*x2+GV[g2i][1]*y2);}
  return 70*n;
}
const EPS=0.01;
function curlSphere(lat,lon,t,str){
  const dLat=(sn(lat+t*0.18,lon+EPS)-sn(lat+t*0.18,lon-EPS))/(2*EPS)*str;
  const dLon=(sn(lat+EPS,lon+t*0.18)-sn(lat-EPS,lon+t*0.18))/(2*EPS)*str/Math.max(Math.abs(Math.cos(lat)),0.12);
  return{dLat,dLon};
}

// ── WAVE SYSTEM ───────────────────────────────────────────────────
const waves=[];
function spawnWave(amplitude){
  if(waves.length>=CFG.wave.count) waves.shift();
  // Random point on unit sphere
  const th=Math.random()*Math.PI*2, ph=Math.acos(2*Math.random()-1);
  waves.push({
    ox:Math.sin(ph)*Math.cos(th),
    oy:Math.sin(ph)*Math.sin(th),
    oz:Math.cos(ph),
    radius:0,
    amp:amplitude,
  });
}
function angDist(ax,ay,az,bx,by,bz){
  return Math.acos(Math.max(-1,Math.min(1,ax*bx+ay*by+az*bz)));
}
function waveDisplace(ux,uy,uz){
  let total=0;
  for(let i=0;i<waves.length;i++){
    const w=waves[i];
    const dist=angDist(ux,uy,uz,w.ox,w.oy,w.oz);
    const diff=dist-w.radius;
    const width=0.38;
    if(Math.abs(diff)<width){
      const profile=Math.cos((diff/width)*(Math.PI/2));
      const decay=Math.exp(-w.radius*CFG.wave.decay);
      total+=profile*w.amp*decay*CFG.wave.lift;
    }
  }
  return total;
}

// ── ROTATION ──────────────────────────────────────────────────────
let rotY=0;
const rotXA=0.20;
function rot(x,y,z){
  const x2=x*Math.cos(rotY)+z*Math.sin(rotY);
  const z2=-x*Math.sin(rotY)+z*Math.cos(rotY);
  return{x:x2,y:y*Math.cos(rotXA)-z2*Math.sin(rotXA),z:y*Math.sin(rotXA)+z2*Math.cos(rotXA)};
}

function drawSphere(glow,pa){
  // Shadow
  const shd=ctx.createRadialGradient(cx,cy+SR*0.90,SR*0.08,cx,cy+SR*0.90,SR*0.82);
  shd.addColorStop(0,`rgba(211,174,55,${0.06+pa*0.05})`);
  shd.addColorStop(1,'rgba(0,0,0,0)');
  ctx.beginPath();ctx.ellipse(cx,cy+SR*0.86,SR*0.70,SR*0.16,0,0,Math.PI*2);
  ctx.fillStyle=shd;ctx.fill();

  // Base sphere
  const bg=ctx.createRadialGradient(cx-SR*0.28,cy-SR*0.28,SR*0.04,cx+SR*0.08,cy+SR*0.08,SR*1.04);
  bg.addColorStop(0,'#1e1408');bg.addColorStop(0.3,'#130d0a');
  bg.addColorStop(0.8,'#090505');bg.addColorStop(1,'#020202');
  ctx.beginPath();ctx.arc(cx,cy,SR,0,Math.PI*2);
  ctx.fillStyle=bg;ctx.fill();

  // Specular highlight
  const sp=ctx.createRadialGradient(cx-SR*0.30,cy-SR*0.34,1,cx-SR*0.14,cy-SR*0.16,SR*0.50);
  sp.addColorStop(0,`rgba(255,236,160,${0.08+glow*0.16})`);
  sp.addColorStop(0.55,`rgba(211,174,55,${0.02+glow*0.05})`);
  sp.addColorStop(1,'rgba(211,174,55,0)');
  ctx.beginPath();ctx.arc(cx,cy,SR,0,Math.PI*2);
  ctx.fillStyle=sp;ctx.fill();

  // Thinking shimmer
  if(isThinking(currentState)||isThinking(prevState)){
    const tb=isThinking(currentState)?ease(transT):1-ease(transT);
    if(tb>0.01){
      for(let i=0;i<3;i++){
        const a=T*1.2+i*(Math.PI*2/3);
        const gs=ctx.createRadialGradient(
          cx+Math.cos(a)*SR*0.38,cy+Math.sin(a)*SR*0.38,SR*0.04,
          cx+Math.cos(a)*SR*0.38,cy+Math.sin(a)*SR*0.38,SR*0.52
        );
        gs.addColorStop(0,`rgba(211,174,55,${0.09*tb})`);
        gs.addColorStop(1,'rgba(211,174,55,0)');
        ctx.beginPath();ctx.arc(cx,cy,SR,0,Math.PI*2);
        ctx.fillStyle=gs;ctx.fill();
      }
    }
  }

  // Rim glow
  const rim=ctx.createRadialGradient(cx,cy,SR*0.80,cx,cy,SR*1.08);
  rim.addColorStop(0,'rgba(211,174,55,0)');
  rim.addColorStop(0.55,`rgba(211,174,55,${0.03+glow*0.16})`);
  rim.addColorStop(1,`rgba(211,174,55,${0.07+glow*0.46})`);
  ctx.beginPath();ctx.arc(cx,cy,SR,0,Math.PI*2);
  ctx.fillStyle=rim;ctx.fill();
}


// One pre-drawn dot per depth step, reused every frame (cheap on a weak PC).
const SPRITES = Array.from({ length: 12 }, (_, i) => {
  const depth = i / 11, fb = 0.12 + depth * 0.58, r = 16;
  const c = document.createElement('canvas');
  c.width = c.height = r * 2;
  const g2 = c.getContext('2d');
  const g = g2.createRadialGradient(r - r * 0.36, r - r * 0.4, r * 0.04, r, r, r);
  g.addColorStop(0, `rgba(255,240,165,${0.42 + fb})`);
  g.addColorStop(0.42, `rgba(211,174,55,${0.48 + fb * 0.55})`);
  g.addColorStop(1, `rgba(72,50,6,${0.28 + depth * 0.38})`);
  g2.beginPath(); g2.arc(r, r, r, 0, Math.PI * 2);
  g2.fillStyle = g; g2.fill();
  return c;
});
function drawDot(px, py, r, depth) {
  if (r < 0.3) return;
  ctx.drawImage(SPRITES[Math.round(Math.max(0, Math.min(1, depth)) * 11)], px - r, py - r, r * 2, r * 2);
}

let dots = [];
const PHI = Math.PI * (3 - Math.sqrt(5));
function buildParticles(n) {
  dots = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2, r = Math.sqrt(1 - y * y), th = PHI * i;
    dots.push({
      lat: Math.asin(Math.max(-1, Math.min(1, y))),
      lon: Math.atan2(r * Math.sin(th), r * Math.cos(th)),
      seed: Math.random() * 100,
      pAmp: 0.5 + Math.random() * 0.9,
      velLat: 0, velLon: 0,
    });
  }
}
buildParticles(CFG.particleCounts[CFG.quality]);

let currentState = 'idle', prevState = 'idle', transT = 1, smoothAmp = 0, lastWaveSpawn = 0;
let T = 0, rafId = null, last = 0;
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

// One 1/60 s step of motion.
function step() {
  T += 0.016;
  if (transT < 1) transT = Math.min(1, transT + 0.016 / CFG.transition.sec);
  const te = ease(transT);

  if (currentState === 'speak') {
    const raw = 0.18 + Math.abs(Math.sin(T * 2.0)) * 0.24 + Math.abs(Math.sin(T * 5.1 + 0.9)) * 0.13 + Math.abs(Math.sin(T * 12.3 + 2.0)) * 0.06;
    smoothAmp += (raw - smoothAmp) * (raw > smoothAmp ? 0.45 : 0.10);
  } else {
    smoothAmp *= 0.90;
  }
  const idleBreath = currentState === 'idle' ? 0.010 + Math.sin(T * 0.62) * 0.007 : 0;
  const pa = currentState === 'speak' ? smoothAmp : idleBreath;

  if (currentState === 'speak' && smoothAmp > CFG.wave.minAmp && T - lastWaveSpawn > 0.18) {
    spawnWave(smoothAmp); lastWaveSpawn = T;
  }
  if (currentState === 'idle' && T - lastWaveSpawn > 3.5) { spawnWave(0.12); lastWaveSpawn = T; }
  if (currentState === 'approval' && T - lastWaveSpawn > 1.1) { spawnWave(0.3); lastWaveSpawn = T; }
  if (currentState === 'tool' && T - lastWaveSpawn > 0.6) { spawnWave(0.18); lastWaveSpawn = T; }
  for (let i = waves.length - 1; i >= 0; i--) {
    waves[i].radius += CFG.wave.speed * 0.016;
    if (waves[i].radius > Math.PI) waves.splice(i, 1);
  }

  rotY += currentState === 'idle' ? CFG.rotation.base : lerp(CFG.rotation.base, CFG.rotation.active, te) * (currentState === 'tool' ? 3 : 1);
  const curlStr = CFG.curl.base + (currentState === 'idle' ? 0 : 0.003);
  for (const d of dots) {
    const { dLat, dLon } = curlSphere(d.lat + d.seed, d.lon + d.seed, T, curlStr);
    const kick = pa * d.pAmp * 0.005;
    d.velLat = (d.velLat + dLat + (Math.random() - 0.5) * kick) * CFG.damping.lat;
    d.velLon = (d.velLon + dLon + (Math.random() - 0.5) * kick) * CFG.damping.lon;
    d.lat = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, d.lat + d.velLat));
    d.lon += d.velLon;
    if (d.lon > Math.PI) d.lon -= Math.PI * 2;
    if (d.lon < -Math.PI) d.lon += Math.PI * 2;
  }
  return { pa, te, idleBreath };
}

function render({ pa, te, idleBreath }) {
  const glow = lerp(CFG.glow[prevState], CFG.glow[currentState], te);
  const burst = lerp(CFG.burst[prevState], CFG.burst[currentState], te);
  const baseR = SR + pa * burst + idleBreath * SR * 0.04;
  ctx.clearRect(0, 0, W, H);
  drawSphere(glow, pa);
  const proj = dots.map((d) => {
    const cl = Math.cos(d.lat);
    const ux = cl * Math.cos(d.lon), uy = Math.sin(d.lat), uz = cl * Math.sin(d.lon);
    const p = rot(ux, uy, uz);
    const r = baseR + waveDisplace(ux, uy, uz);
    return { px: cx + p.x * r, py: cy + p.y * r, pz: p.z, depth: (p.z + 1) / 2, pAmp: d.pAmp };
  });
  proj.sort((a, b) => a.pz - b.pz);
  for (const d of proj) {
    if (d.depth < 0.04) continue;
    drawDot(d.px, d.py, 1.6 + d.depth * 3.4 + pa * d.pAmp * 3.5 * d.depth, d.depth);
  }
}

// Draws at 30 fps (two motion steps per picture) to stay light on old hardware.
function frame(now) {
  rafId = requestAnimationFrame(frame);
  if (now - last < 31) return;
  last = now;
  step();
  render(step());
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { cancelAnimationFrame(rafId); rafId = null; }
  else if (!rafId) rafId = requestAnimationFrame(frame);
});
rafId = requestAnimationFrame(frame);

window.orb = {
  setState(s) {
    if (!(s in CFG.glow) || s === currentState) return;
    prevState = currentState; currentState = s; transT = 0;
  },
  get state() { return currentState; },
  setQuality(q) {
    if (CFG.particleCounts[q]) buildParticles(CFG.particleCounts[q]);
  },
};
