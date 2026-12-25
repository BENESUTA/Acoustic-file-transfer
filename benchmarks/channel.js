import {RATE, Resampler} from '../src/modem/ofdm.js'

export function random(seed=0x4152) {
  return () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
    return (seed>>>0)/4294967296
  }
}
export const channels = {
  clean:{},
  noise:{noise:0.13},
  impulse:{spike:0.006},
  echo:{echoes:[[43,0.5],[113,-0.28],[204,0.19],[392,0.095]]},
  multipath:{echoes:[[17,0.7],[53,0.34]]},
  filtered:{lowpass:0.75,noise:0.026},
  clock:{rate:44100,ppm:230},
  offset:{hz:5},
  gain:{gain:true,noise:0.014},
  clip:{clip:0.21},
  dropout:{drop:0.028},
  ambient:{tone:0.12,noise:0.05},
  room:{rate:48000,ppm:-135,echoes:[[27,0.45],[91,0.22],[224,-0.15]],noise:0.04,lowpass:0.31,tone:0.035},
  severe:{rate:44100,ppm:300,echoes:[[68,0.68],[170,0.45],[390,-0.35]],noise:0.09,lowpass:0.48}
}
// Windowed Hilbert transformer for an additive frequency offset, separate from clock skew.
function offsetSignal(x,hz) {
  const y=new Float32Array(x.length)
  for (let i=0;i<x.length;i++) {
    let hilbert=0
    for (let k=1;k<40;k+=2) hilbert+=((x[i-k]||0)-(x[i+k]||0))*(1+Math.cos(Math.PI*k/40))/(Math.PI*k)
    const a=2*Math.PI*hz*i/RATE
    y[i]=x[i]*Math.cos(a)-hilbert*Math.sin(a)
  }
  return y
}
export function through(pcm, config={}, seed=1) {
  const rand=random(seed)
  const {noise=0,rate=RATE,ppm=0,hz=0,echoes=[],lowpass=0,tone=0,spike=0,drop=0,clip=1,gain=false}=config
  const pad=300+Math.floor(rand()*1800)
  const x=hz ? offsetSignal(pcm,hz) : pcm
  const out=new Float32Array(x.length+pad+960)
  let filter=0
  const gap=Math.floor((0.45+rand()*0.35)*x.length)
  for (let i=0;i<out.length;i++) {
    const j=i-pad
    let a=x[j]||0
    for (const [delay,level] of echoes) a+=level*(x[j-delay]||0)
    filter=(1-lowpass)*a+lowpass*filter
    a=filter*(gain?0.55+0.43*Math.sin(j/980):1)
    if (noise) a+=noise*Math.sqrt(-2*Math.log(rand()+1e-12))*Math.cos(rand()*2*Math.PI)
    if (spike && rand()<spike) a+=rand()>0.5?1:-1
    if (tone) a+=tone*(Math.sin(i*2*Math.PI*1250/RATE)+0.5*Math.sin(i*2*Math.PI*360/RATE))
    out[i]=j>=gap && j<gap+drop*RATE ? 0 : Math.max(-clip,Math.min(clip,a))
  }
  const capture=new Resampler(RATE,rate*(1+ppm/1e6)).feed(out)
  return new Resampler(rate,RATE).feed(capture)
}
