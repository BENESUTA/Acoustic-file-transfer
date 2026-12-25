export const $=id=>document.getElementById(id)
export function size(n) {
  if (n>=1048576) return (n/1048576).toFixed(2)+' MiB'
  if (n>=1024) return (n/1024).toFixed(1)+' KiB'
  return Math.round(n)+' B'
}
export function duration(sec) {
  if (!Number.isFinite(sec)) return '—'
  sec=Math.max(0,Math.ceil(sec))
  const pad=x=>String(x).padStart(2,'0')
  return (sec>=3600?Math.floor(sec/3600)+':':'')+pad(Math.floor(sec/60)%60)+':'+pad(sec%60)
}
export function icons() {
  const paths={
    help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4.4 2.7Q12 12.5 12 14 M12 17h.01',
    gear:'M9 4 10 2h4l1 2 2 1 2.4-.2 2 3.6L20 11v2l1.4 2.6-2 3.6L17 19l-2 1-1 2h-4l-1-2-2-1-2.4.2-2-3.6L4 13v-2L2.6 8.4l2-3.6L7 5z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
    up:'M12 16V3 M6 9l6-6 6 6 M3 15v5h18v-5',down:'M12 3v13 M6 10l6 6 6-6 M3 15v5h18v-5',
    mic:'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0z M5 11v1a7 7 0 1 0 14 0v-1 M12 19v3 M8 22h8',
    plane:'m3 10 18-7-7 18-3-8-8-3z M11 13 21 3',
    volume:'M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
    wave:'M2 12h3l2-6 4 14 4-17 3 12 2-3h2',stop:'M5 5h14v14H5z',
    shield:'M12 2 3 6v6q0 6 9 10 9-4 9-10V6z M8 12l3 3 5-6',x:'M5 5l14 14M5 19 19 5',
    check:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M7 12l3 3 7-7',
    external:'M6 18 18 6 M7 6h11v11'
  }
  for (const el of document.querySelectorAll('i[data-icon]')) {
    el.setAttribute('aria-hidden','true')
    el.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[el.dataset.icon]+'"/></svg>'
  }
}

// Stationary illustration only while idle. Live plots are sampled at most 12 Hz.
function idle(c,w,h) {
  const grad=c.createLinearGradient(0,0,w,0)
  for(const [p,color] of [[0,'#2742ce'],[0.27,'#4989ff'],[0.51,'#57e7ff'],[0.76,'#489dff'],[1,'#5350ff']]) grad.addColorStop(p,color)
  c.strokeStyle=grad
  c.globalCompositeOperation='lighter'
  for(let layer=0;layer<47;layer++) {
    c.beginPath()
    const f=layer/46
    for(let i=0;i<=w;i+=1.5) {
      const x=i/w, d=x-0.51
      const env=0.075+0.35*Math.exp(-16*d*d)
      const y=Math.sin(x*14.6-0.9+3.1*f)*Math.cos(x*5.1+0.6+1.9*f)
        +0.39*Math.cos(x*20+3*f+0.8)*Math.sin(x*4.4+3*f)
      c.lineTo(i,h*(0.5+y*env))
    }
    c.lineWidth=layer%9===0?1.1:0.7
    c.globalAlpha=layer%9===0?0.51:0.21
    c.stroke()
  }
  c.globalCompositeOperation='source-over';c.globalAlpha=1
}
export class Display {
  constructor() {
    this.canvas=$('graph')
    this.c=this.canvas.getContext('2d')
    this.t=new Float32Array(2048)
    this.freq=new Uint8Array(1024)
    this.reset()
    for(const opt of $('plot').options) {
      if (opt.value==='off') continue
      const label=document.createElement('label'), box=document.createElement('input')
      box.type='checkbox'; box.checked=true
      label.append(box,opt.text); $('plots').append(label)
      box.onchange=()=>{
        opt.disabled=!box.checked
        if (opt.disabled && opt.selected) $('plot').value='off'
        this.draw()
      }
    }
    $('plot').onchange=()=>this.draw()
    new ResizeObserver(()=>this.draw()).observe($('scope'))
  }
  reset() {
    this.points=[]; this.history=[]; this.drawOnce=true
    $('snr').textContent='SNR −− dB'; $('level').textContent='−− dBFS'
  }
  connect(monitor) {
    this.monitor=monitor
    clearInterval(this.timer)
    if (monitor) this.timer=setInterval(()=>{if(!document.hidden)this.draw()},90)
    else $('level').textContent='−− dBFS'
    this.draw()
  }
  draw() {
    const mode=$('plot').value, canvas=this.canvas, c=this.c
    const w=canvas.clientWidth,h=canvas.clientHeight, scale=Math.min(devicePixelRatio||1,2)
    if(!w || !h) return
    if (canvas.width!==Math.round(w*scale)||canvas.height!==Math.round(h*scale)) {
      canvas.width=Math.round(w*scale); canvas.height=Math.round(h*scale)
    }
    c.setTransform(scale,0,0,scale,0,0)
    if (mode!=='waterfall'||!this.monitor) c.clearRect(0,0,w,h)
    if (mode==='off') return
    if (mode!=='waterfall') {
      c.beginPath()
      for (let x=w/2%30;x<w;x+=30){c.moveTo(x,0);c.lineTo(x,h)}
      for (let y=h/2%26;y<h;y+=26){c.moveTo(0,y);c.lineTo(w,y)}
      c.strokeStyle='#89bbff1a';c.lineWidth=0.8;c.stroke()
    }
    if(this.monitor) {
      this.monitor.getFloatTimeDomainData(this.t)
      const power=this.t.reduce((s,x)=>s+x*x,0)/this.t.length
      $('level').textContent=(power>1e-10?Math.round(10*Math.log10(power)):'−∞')+' dBFS'
    } else if (mode==='wave') {idle(c,w,h);return}
    c.lineWidth=1.5; c.strokeStyle=c.fillStyle='#60ddff'
    if (mode==='iq') {
      for (let i=0;i<this.points.length;i+=2) c.fillRect(w/2+this.points[i]*h*0.4,h/2-this.points[i+1]*h*0.4,3,3)
    } else if (mode==='speed'||mode==='wave') {
      const speed=mode==='speed', source=speed?this.history:this.t
      const max=speed?Math.max(1,...source):Math.max(.01,...this.t.map(Math.abs))
      c.beginPath()
      for(let i=0;i<w;i++) {
        const v=source[Math.floor(i/w*(speed?source.length:512))]||0
        c.lineTo(i,speed?h*(0.95-0.9*v/max):h*(0.5-0.43*v/max))
      }
      c.stroke()
    } else if (this.monitor) {
      this.monitor.getByteFrequencyData(this.freq)
      const top=Math.min(1024,Math.floor(1024*24000/this.monitor.context.sampleRate))
      if (mode==='spectrum') {
        for(let i=0;i<w;i+=4)c.fillRect(i,h,2,-h*this.freq[Math.floor(i*top/w)]/255)
      } else {
        c.drawImage(canvas,-3,0,w,h)
        for(let i=0;i<h;i+=2) {
          const v=this.freq[Math.floor(i*top/h)]/255
          c.fillStyle='hsl('+(235-v*66)+' 85% '+(10+65*v)+'%)'
          c.fillRect(w-3,h-i-2,3,2)
        }
      }
    }
  }
}
