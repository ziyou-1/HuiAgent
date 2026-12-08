export type MotionTemplateKind =
  | 'title'
  | 'lower-third'
  | 'data-callout'
  | 'logo'
  | 'ui-demo'
  | 'transition'

export interface MotionTemplateInput {
  kind: MotionTemplateKind
  title?: string
  subtitle?: string
  eyebrow?: string
  value?: number
  unit?: string
  accent?: string
  background?: string
  durationMs?: number
  width?: number
  height?: number
}

export interface MotionTemplate {
  kind: MotionTemplateKind
  html: string
  width: number
  height: number
  durationMs: number
  notes: string
}

const BASE_CSS = `
*{box-sizing:border-box}
html,body{width:100%;height:100%;margin:0;overflow:hidden}
body{font-family:Inter,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#fff}
.stage{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:7%}
.eyebrow{font-size:2vh;letter-spacing:.22em;text-transform:uppercase;opacity:.7;margin-bottom:2.2vh}
.title{font-size:9vh;line-height:1.02;font-weight:760;letter-spacing:-.04em;margin:0;text-wrap:balance}
.subtitle{font-size:3.1vh;line-height:1.35;opacity:.72;margin:2.4vh 0 0;max-width:70%}
.rule{height:1.1vh;min-height:4px;border-radius:99px;margin:2.8vh 0 0;width:18%}
`

function shell(options: {
  css: string
  body: string
  script: string
  background: string
  durationMs: number
}): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
${BASE_CSS}
body{background:${options.background}}
${options.css}
</style></head><body>${options.body}<script>
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const easeOutCubic=t=>1-Math.pow(1-t,3);
const easeInCubic=t=>t*t*t;
const smooth=t=>t*t*(3-2*t);
const durationMs=${Math.max(500, Math.round(options.durationMs))};
${options.script}
window.__seek(0);
</script></body></html>`
}

export function getMotionTemplate(input: MotionTemplateInput): MotionTemplate {
  const durationMs = clampNumber(input.durationMs, 500, 120_000, 5_000)
  const width = clampNumber(input.width, 320, 3_840, 1080)
  const height = clampNumber(input.height, 320, 3_840, 1920)
  const accent = safeColor(input.accent, '#7c5cff')
  const background = safeColor(input.background, '#0a0a0c')
  const title = escapeHtml(input.title?.trim() || 'Your product')
  const subtitle = escapeHtml(
    input.subtitle?.trim() || 'A short line that explains the promise.'
  )
  const eyebrow = escapeHtml(input.eyebrow?.trim() || '')
  const value = Number.isFinite(input.value) ? Number(input.value) : 128
  const unit = escapeHtml(input.unit?.trim() || '')
  if (input.kind === 'title') {
    return {
      kind: input.kind,
      width,
      height,
      durationMs,
      notes: '大标题 + 副标题，适合开场、章节卡和结尾落版。',
      html: shell({
        background,
        durationMs,
        css: `.title{color:#fff}.rule{background:${accent}}.glow{position:absolute;width:70vh;height:70vh;border-radius:50%;background:${accent};filter:blur(110px);opacity:.18}`,
        body: `<div class="glow" id="glow"></div><div class="stage"><div class="eyebrow" id="eyebrow">${eyebrow}</div><h1 class="title" id="title">${title}</h1><div class="rule" id="rule"></div><p class="subtitle" id="subtitle">${subtitle}</p></div>`,
        script: `
const titleEl=document.getElementById('title');
const subEl=document.getElementById('subtitle');
const ruleEl=document.getElementById('rule');
const eyebrowEl=document.getElementById('eyebrow');
const glowEl=document.getElementById('glow');
window.__seek=(timeMs)=>{
  const t=clamp(timeMs/durationMs,0,1);
  const enter=easeOutCubic(clamp(t/0.24,0,1));
  const exit=easeInCubic(clamp((t-0.82)/0.18,0,1));
  const opacity=enter*(1-exit);
  titleEl.style.opacity=String(opacity);
  titleEl.style.transform='translateY('+((1-enter)*38-exit*22)+'px) scale('+(0.965+enter*0.035)+')';
  subEl.style.opacity=String(clamp((t-0.14)/0.26,0,1)*(1-exit));
  subEl.style.transform='translateY('+((1-clamp((t-0.14)/0.26,0,1))*18)+'px)';
  ruleEl.style.transform='scaleX('+smooth(clamp((t-0.08)/0.34,0,1))+')';
  eyebrowEl.style.opacity=String(clamp((t-0.04)/0.2,0,1)*(1-exit));
  glowEl.style.opacity=String(0.12+0.1*Math.sin(t*Math.PI));
  glowEl.style.transform='scale('+(0.9+0.18*smooth(t))+')';
};`
      })
    }
  }
  if (input.kind === 'lower-third') {
    return {
      kind: input.kind,
      width,
      height,
      durationMs,
      notes: '左下角人名条，适合证言、采访和讲解。',
      html: shell({
        background: 'transparent',
        durationMs,
        css: `.stage{align-items:flex-start;justify-content:flex-end;padding:7vh 7vw}.card{display:flex;align-items:center;gap:1.6vw;background:rgba(12,12,16,.86);border:1px solid rgba(255,255,255,.12);border-radius:1.4vh;padding:1.7vh 2.2vw;backdrop-filter:blur(10px);box-shadow:0 18px 60px rgba(0,0,0,.35)}.bar{width:.55vw;min-width:5px;height:6.2vh;border-radius:99px;background:${accent}}.name{font-size:3.4vh;font-weight:700}.role{font-size:2.1vh;opacity:.66;margin-top:.5vh}`,
        body: `<div class="stage"><div class="card" id="card"><div class="bar"></div><div><div class="name">${title}</div><div class="role">${subtitle}</div></div></div></div>`,
        script: `
const card=document.getElementById('card');
window.__seek=(timeMs)=>{
  const t=clamp(timeMs/durationMs,0,1);
  const enter=easeOutCubic(clamp(t/0.18,0,1));
  const exit=easeInCubic(clamp((t-0.8)/0.2,0,1));
  card.style.opacity=String(enter*(1-exit));
  card.style.transform='translateX('+((1-enter)*-90-exit*40)+'px)';
};`
      })
    }
  }
  if (input.kind === 'data-callout') {
    const formatted = Number.isInteger(value) ? String(value) : value.toFixed(1)
    return {
      kind: input.kind,
      width,
      height,
      durationMs,
      notes: '数字增长 + 说明，适合数据、增长和结果证明。',
      html: shell({
        background,
        durationMs,
        css: `.value{font-size:17vh;line-height:.9;font-weight:800;letter-spacing:-.06em;font-variant-numeric:tabular-nums}.unit{font-size:4vh;font-weight:650;color:${accent};margin-left:1vw}.label{font-size:3vh;opacity:.72;margin-top:2.4vh}.bar{width:34%;height:.9vh;min-height:4px;border-radius:99px;background:rgba(255,255,255,.12);margin-top:3vh;overflow:hidden}.fill{height:100%;width:100%;transform-origin:left;background:${accent}}`,
        body: `<div class="stage"><div><span class="value" id="value">0</span><span class="unit">${unit}</span></div><div class="label">${title}</div><div class="bar"><div class="fill" id="fill"></div></div></div>`,
        script: `
const valueEl=document.getElementById('value');
const fillEl=document.getElementById('fill');
const target=${formatted};
window.__seek=(timeMs)=>{
  const t=clamp(timeMs/durationMs,0,1);
  const p=easeOutCubic(clamp(t/0.62,0,1));
  const current=target*p;
  valueEl.textContent=${Number.isInteger(value)}?String(Math.round(current)):current.toFixed(1);
  valueEl.style.opacity=String(clamp(t/0.12,0,1));
  fillEl.style.transform='scaleX('+p+')';
};`
      })
    }
  }
  if (input.kind === 'logo') {
    return {
      kind: input.kind,
      width,
      height,
      durationMs,
      notes: '品牌落版，适合片尾收束。',
      html: shell({
        background,
        durationMs,
        css: `.ring{position:absolute;width:34vh;height:34vh;border-radius:50%;border:1px solid ${accent};opacity:.5}.logo{font-size:8vh;font-weight:800;letter-spacing:-.05em}.tagline{font-size:2.4vh;opacity:.62;margin-top:1.8vh}`,
        body: `<div class="stage"><div class="ring" id="ring"></div><div class="logo" id="logo">${title}</div><div class="tagline" id="tagline">${subtitle}</div></div>`,
        script: `
const ring=document.getElementById('ring');
const logo=document.getElementById('logo');
const tagline=document.getElementById('tagline');
window.__seek=(timeMs)=>{
  const t=clamp(timeMs/durationMs,0,1);
  const enter=easeOutCubic(clamp(t/0.42,0,1));
  logo.style.opacity=String(enter);
  logo.style.transform='scale('+(0.82+enter*0.18)+')';
  ring.style.opacity=String(0.16+0.34*enter);
  ring.style.transform='scale('+(0.6+enter*0.55)+')';
  tagline.style.opacity=String(clamp((t-0.32)/0.28,0,1)*0.8);
  tagline.style.transform='translateY('+((1-clamp((t-0.32)/0.28,0,1))*14)+'px)';
};`
      })
    }
  }
  if (input.kind === 'ui-demo') {
    return {
      kind: input.kind,
      width,
      height,
      durationMs,
      notes: '轻量 UI 窗口演示，适合产品功能、界面和操作流。',
      html: shell({
        background,
        durationMs,
        css: `.window{width:76%;height:66%;background:#111217;border:1px solid rgba(255,255,255,.14);border-radius:1.6vh;box-shadow:0 30px 120px rgba(0,0,0,.5);overflow:hidden;display:flex;flex-direction:column}.bar{height:5.4vh;display:flex;align-items:center;gap:.8vw;padding:0 1.6vw;border-bottom:1px solid rgba(255,255,255,.08)}.dot{width:1.2vh;height:1.2vh;border-radius:50%;background:#3a3b42}.body{flex:1;display:flex}.side{width:22%;border-right:1px solid rgba(255,255,255,.08);padding:2vh 1.4vw;display:flex;flex-direction:column;gap:1.1vh}.nav{height:1.2vh;border-radius:99px;background:rgba(255,255,255,.12)}.nav.on{background:${accent}}.main{flex:1;padding:2.4vh 2.2vw;display:grid;grid-template-columns:1fr 1fr;gap:1.6vw}.card{background:rgba(255,255,255,.055);border:1px solid rgba(255,255,255,.09);border-radius:1.1vh;padding:1.8vh 1.4vw;display:flex;flex-direction:column;gap:1vh}.line{height:1.1vh;border-radius:99px;background:rgba(255,255,255,.16)}.line.short{width:52%}.chip{width:42%;height:3.2vh;border-radius:99px;background:${accent};opacity:.9}.cursor{position:absolute;width:1.3vh;height:1.3vh;border-radius:50%;background:#fff;box-shadow:0 0 0 .5vh ${accent}55}`,
        body: `<div class="stage"><div class="window" id="window"><div class="bar"><div class="dot"></div><div class="dot"></div><div class="dot"></div><div class="line" style="width:28%;margin-left:1vw"></div></div><div class="body"><div class="side"><div class="nav on"></div><div class="nav"></div><div class="nav"></div><div class="nav"></div></div><div class="main"><div class="card" id="c1"><div class="line short"></div><div class="line"></div><div class="line" style="width:74%"></div><div class="chip" style="margin-top:auto"></div></div><div class="card" id="c2"><div class="line short"></div><div class="line"></div><div class="line" style="width:64%"></div><div class="chip" style="margin-top:auto"></div></div><div class="card" id="c3"><div class="line short"></div><div class="line"></div><div class="line" style="width:82%"></div></div><div class="card" id="c4"><div class="line short"></div><div class="line"></div><div class="line" style="width:58%"></div></div></div></div></div><div class="cursor" id="cursor"></div></div>`,
        script: `
const win=document.getElementById('window');
const cards=['c1','c2','c3','c4'].map(id=>document.getElementById(id));
const cursor=document.getElementById('cursor');
window.__seek=(timeMs)=>{
  const t=clamp(timeMs/durationMs,0,1);
  const enter=easeOutCubic(clamp(t/0.22,0,1));
  win.style.opacity=String(enter);
  win.style.transform='translateY('+((1-enter)*34)+'px) scale('+(0.97+enter*0.03)+')';
  cards.forEach((card,index)=>{
    const p=easeOutCubic(clamp((t-0.12-index*0.07)/0.22,0,1));
    card.style.opacity=String(p);
    card.style.transform='translateY('+((1-p)*18)+'px)';
  });
  const move=smooth(clamp((t-0.3)/0.5,0,1));
  cursor.style.left=(30+move*32)+'%';
  cursor.style.top=(56-Math.sin(move*Math.PI)*18)+'%';
  cursor.style.opacity=String(clamp((t-0.25)/0.12,0,1)*(1-clamp((t-0.9)/0.1,0,1)));
};`
      })
    }
  }
  return {
    kind: 'transition',
    width,
    height,
    durationMs,
    notes: '全屏转场，适合章节切换和镜头之间换气。',
    html: shell({
      background,
      durationMs,
      css: `.panel{position:absolute;inset:0;background:${accent};transform-origin:center}.p1{clip-path:inset(0 50% 0 0)}.p2{clip-path:inset(0 0 0 50%);filter:brightness(.82)}.line{position:absolute;left:0;right:0;top:50%;height:1px;background:#fff;opacity:.8}.label{position:absolute;bottom:8%;left:8%;font-size:2.4vh;letter-spacing:.18em;text-transform:uppercase;opacity:.7}`,
      body: `<div class="panel p1" id="p1"></div><div class="panel p2" id="p2"></div><div class="line" id="line"></div><div class="label">${title}</div>`,
      script: `
const p1=document.getElementById('p1');
const p2=document.getElementById('p2');
const line=document.getElementById('line');
window.__seek=(timeMs)=>{
  const t=clamp(timeMs/durationMs,0,1);
  const open=smooth(clamp(t/0.4,0,1));
  const close=smooth(clamp((t-0.6)/0.4,0,1));
  const p=open*(1-close);
  p1.style.transform='translateX('+(-p*50)+'%)';
  p2.style.transform='translateX('+(p*50)+'%)';
  line.style.transform='scaleX('+(1-p)+')';
  line.style.opacity=String(1-p);
};`
    })
  }
}

function safeColor(value: string | undefined, fallback: string): string {
  if (!value) return fallback
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed
  if (/^rgba?\([0-9.,\s%]+\)$/.test(trimmed)) return trimmed
  return fallback
}

function clampNumber(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.round(Number(value))))
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
