import {fft} from './fft.js'
import {crc16, encode, viterbi, shuffle, codedSize} from '../protocol/coding.js'

export const RATE = 24000
// Each group of 9 adjacent bins contains one central pilot.
export const profiles = {
  robust: {n:512, low:24, groups:10, q:false, fast:false, long:true, blocks:1},
  normal: {n:512, low:22, groups:14, q:true, fast:false, long:false, blocks:3},
  rapid:  {n:256, low:12, groups:11, q:true, fast:false, long:false, blocks:6},
  turbo:  {n:256, low:12, groups:11, q:true, fast:true, long:false, blocks:6}
}
export const control = profiles.robust
export const cp = p => p.n / (p.long ? 2 : 4)
export const baud = p => RATE / (p.n + cp(p))
export const rawRate = p => baud(p) * p.groups * (p.q ? 16 : 8)
export const band = p => [p.low, p.low + p.groups*9-1].map(i => Math.round(i*RATE/p.n))
export const MAX_PACKET = 1040
export function validProfile(p) {
  return [256,512,1024].includes(p.n) && Number.isInteger(p.groups) &&
    p.groups >= 4 && p.groups <= 28 && Number.isInteger(p.low) && p.low >= 4 &&
    p.low <= 255 && (p.low + 9*p.groups)*RATE/p.n <= 11000
}
function phyHeader(p, size) {
  if (!validProfile(p) || size < 1 || size > MAX_PACKET) throw Error('Invalid modem parameters')
  const a = new Uint8Array([0xd3, Math.log2(p.n/256) | (+p.q<<2) | (+p.fast<<3) | (+p.long<<4),
    p.low, p.groups, size>>8, size, 0, 0])
  const c=crc16(a.subarray(0,6))
  a[6]=c>>8; a[7]=c
  return a
}
function parsePhy(a) {
  if (a[0] !== 0xd3 || a[1] > 31 || crc16(a.subarray(0,6)) !== (a[6]<<8 | a[7])) return null
  const p={n:256<<(a[1]&3), q:!!(a[1]&4), fast:!!(a[1]&8), long:!!(a[1]&16), low:a[2], groups:a[3]}
  const size=a[4]*256+a[5]
  if (!validProfile(p) || size < 1 || size > MAX_PACKET || sectionLength(size,p) > RATE*6) return null
  return {p,size}
}

export const chirp = Float32Array.from({length:768}, (_,i) =>
  0.42 * Math.sin(2*Math.PI*(950*i + 2800*i*i/768)/RATE) * Math.min(1,i/42,(767-i)/42))
const chirpPower = chirp.reduce((s,x)=>s+x*x,0)
const LEAD=240, GUARD=192, TAIL=288
function sectionLength(size,p) {
  const symbols=Math.ceil(codedSize(size,p.fast) / (p.groups * (p.q ? 16 : 8)))
  return (symbols+1)*(p.n+cp(p))
}
const HEAD = chirp.length + GUARD + sectionLength(8,control)
export const samplesFor = (size,p) => LEAD + HEAD + sectionLength(size,p) + TAIL

function emitSection(out, offset, data, p) {
  const bits=shuffle(encode(data,p.fast)), {n,low,groups,q}=p, prefix=cp(p), width=9*groups
  const re=new Float64Array(n), im=new Float64Array(n), phase=new Float64Array(width)
  let seed=0x5921
  function rand() {
    seed=(Math.imul(1664525,seed)+1013904223)>>>0
    return seed/4294967296
  }
  const gain=0.225*n/Math.sqrt(2*width)
  for (let j=0, sym=0; j<bits.length; sym++) {
    re.fill(0); im.fill(0)
    for (let b=0; b<width; b++) {
      if (!sym) phase[b]=2*Math.PI*rand()
      else if (b%9 !== 4) {
        const a=bits[j++] ?? +(rand()>0.5)
        if (q) {
          const d=bits[j++] ?? +(rand()>0.5)
          phase[b]+=Math.atan2(1-2*d,1-2*a)
        } else phase[b]+=Math.PI*a
      }
      const k=low+b
      re[k]=re[n-k]=Math.cos(phase[b])
      im[k]=Math.sin(phase[b]); im[n-k]=-im[k]
    }
    fft(re,im,true)
    for (let i=-prefix; i<n; i++) {
      const v=gain*re[(i+n)%n]
      out[offset++]=Math.max(-0.86,Math.min(0.86,v))*Math.min(1,(i+prefix)/12)
    }
  }
  return offset
}

export function modulate(data, p=control) {
  const h=phyHeader(p,data.length)
  if (sectionLength(data.length,p)>6*RATE) throw Error('Packet exceeds six seconds')
  const out=new Float32Array(samplesFor(data.length,p))
  out.set(chirp,LEAD)
  const next=emitSection(out,LEAD+chirp.length+GUARD,h,control)
  emitSection(out,next,data,p)
  return out
}

// Differential detection. Estimate common phase and phase slope independently
// in each symbol from two groups of known, stationary pilots.
function readSection(x, offset, size, p) {
  const {n,low,groups,q}=p, prefix=cp(p), width=9*groups
  let re=new Float64Array(n), im=new Float64Array(n)
  let pr=new Float64Array(n), pi=new Float64Array(n)
  const dx=new Float64Array(width), dy=new Float64Array(width)
  const soft=new Float32Array(codedSize(size,p.fast)), points=[]
  let err=0, weight=0
  for (let sym=0,j=0; j<soft.length; sym++,offset+=n+prefix) {
    const start=offset+prefix-Math.round(prefix*0.23)
    re.set(x.subarray(start,start+n)); im.fill(0)
    fft(re,im)
    if (sym) {
      let ar=0,ai=0,br=0,bi=0,total=0
      for (let b=0; b<width; b++) {
        const k=low+b
        const r=dx[b]=re[k]*pr[k]+im[k]*pi[k], t=dy[b]=im[k]*pr[k]-re[k]*pi[k]
        total+=Math.sqrt(r*r+t*t)
        if (b%9===4) {
          if (b<width/2) {ar+=r; ai+=t}
          else {br+=r; bi+=t}
        }
      }
      const avg=Math.max(1e-12,total/width)
      const left=Math.atan2(ai,ar), delta=Math.atan2(bi*ar-br*ai,br*ar+bi*ai)
      for (let b=0; b<width && j<soft.length; b++) {
        const angle=left+delta*(0.5+0.35*(2*b/width-1))
        const c=Math.cos(angle), s=Math.sin(angle)
        const r=dx[b]*c+dy[b]*s, t=dy[b]*c-dx[b]*s
        const amp=Math.sqrt(r*r+t*t)+1e-15
        if (b%9===4) {
          err+=(1-r/amp)*amp
          weight+=amp
          continue
        }
        // Limit narrowband interferers without over-weighting faded carriers.
        const w=1/Math.max(0.7*avg,amp)
        soft[j++]=r*w
        if (q) soft[j++]=t*w
        if (points.length<320 && amp>0.2*avg) points.push(r/amp,t/amp)
      }
    }
    let tmp=re; re=pr; pr=tmp
    tmp=im; im=pi; pi=tmp
  }
  return {...viterbi(shuffle(soft,true),size,p.fast), soft, points,
    snr:Math.min(50,10*Math.log10((weight+1e-12)/(2*Math.max(0,err)+1e-12)))}
}

// Normalized matched filter, evaluated at every sample. The first threshold
// crossing opens a short search window to locate the strongest nearby path.
export function findChirp(x, from=0, until=x.length) {
  const n=chirp.length, last=until-n
  if (from>last) return null
  let energy=0, score=0, best=-1, end=last
  for (let j=0; j<n; j++) energy+=x[from+j]**2
  for (let i=from; i<=end; i++) {
    if (i>from) energy+=x[i+n-1]**2-x[i-1]**2
    if (energy < 1e-8) continue
    let sum=0
    for (let j=0; j<n; j+=2) sum+=x[i+j]*chirp[j]+x[i+j+1]*chirp[j+1]
    const r=sum*sum/(energy*chirpPower)
    if (r>0.0484 && r>score) {
      if (!score) end=Math.min(last,i+105)
      score=r; best=i
    }
  }
  return best<0 ? null : {at:best, sync:Math.sqrt(score)}
}

// Bounded sliding input with retained partial header/body across callbacks.
export class Demodulator {
  constructor(onFrame) {
    this.onFrame=onFrame
    this.buf=new Float32Array(RATE*7)
    this.used=0; this.pos=0; this.pending=null
    this.badHeaders=0
  }
  push(samples) {
    for (let i=0;i<samples.length;i+=4096) {
      const chunk=samples.subarray(i,i+4096)
      this.buf.set(chunk,this.used)
      this.used+=chunk.length
      this.scan()
      if (this.pos>=4096) {
        this.buf.copyWithin(0,this.pos,this.used)
        this.used-=this.pos; this.pos=0
      }
    }
  }
  scan() {
    for (;;) {
      if (!this.pending) {
        if (this.used-this.pos<HEAD) return
        const match=findChirp(this.buf,this.pos,this.used-HEAD+chirp.length)
        if (!match) {this.pos=this.used-HEAD+1; return}
        this.pos=match.at
        const h=readSection(this.buf,this.pos+chirp.length+GUARD,8,control)
        const meta=parsePhy(h.bytes)
        if (!meta) { this.pos+=120; this.badHeaders++; continue }
        this.pending={...meta, sync:match.sync, length:HEAD+sectionLength(meta.size,meta.p)}
      }
      const {p,size,sync,length}=this.pending
      if (this.used-this.pos<length) return
      const result=readSection(this.buf,this.pos+HEAD,size,p)
      this.pos+=length-24
      this.pending=null
      this.onFrame({...result,p,sync})
    }
  }
}

// Fractional source position survives arbitrary input chunk boundaries.
export class Resampler {
  constructor(source, target=RATE) {
    this.step=source/target
    this.pos=0; this.last=0
  }
  feed(x) {
    if (!x.length || this.step===1) return x
    const out=new Float32Array(Math.ceil((x.length+1)/this.step)+1)
    let j=0, pos=this.pos
    for (;pos<x.length-1;pos+=this.step) {
      const i=Math.floor(pos), a=i<0?this.last:x[i]
      out[j++]=a+(x[i+1]-a)*(pos-i)
    }
    this.last=x[x.length-1]
    this.pos=pos-x.length
    return out.subarray(0,j)
  }
}
