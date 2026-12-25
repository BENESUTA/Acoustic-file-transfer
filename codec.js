(()=>{
'use strict'
// modem/fft.js
const module2=(()=>{
// In-place radix-2 FFT. One plan per supported transform length.
const plans = new Map()
function plan(n) {
  if (plans.has(n)) return plans.get(n)
  if (n < 2 || (n & (n-1))) throw Error('FFT length')
  const cos = new Float64Array(n/2), sin = new Float64Array(n/2), rev = new Uint16Array(n)
  for (let i=0; i<n/2; i++) {
    cos[i] = Math.cos(2*Math.PI*i/n)
    sin[i] = Math.sin(2*Math.PI*i/n)
  }
  for (let i=1; i<n; i++) rev[i] = (rev[i>>1] >> 1) | ((i & 1) * n/2)
  const p = {cos, sin, rev}
  plans.set(n, p)
  return p
}
function fft(re, im, inverse = false) {
  const n = re.length, {cos,sin,rev} = plan(n)
  for (let i=0; i<n; i++) {
    const j=rev[i]
    if (j <= i) continue
    let x=re[i]; re[i]=re[j]; re[j]=x
    x=im[i]; im[i]=im[j]; im[j]=x
  }
  for (let h=1; h<n; h*=2) {
    const step=n/(2*h)
    for (let i=0; i<n; i+=2*h) {
      for (let k=0; k<h; k++) {
        const a=i+k, b=a+h, c=cos[k*step], s=inverse ? sin[k*step] : -sin[k*step]
        const x=c*re[b]-s*im[b], y=s*re[b]+c*im[b]
        re[b]=re[a]-x; im[b]=im[a]-y
        re[a]+=x; im[a]+=y
      }
    }
  }
  if (inverse) for (let i=0; i<n; i++) { re[i]/=n; im[i]/=n }
}

return {fft}
})()
// protocol/coding.js
const module3=(()=>{
// CRC-32/ISO-HDLC and CRC-16/CCITT-FALSE
const crcTable = Uint32Array.from({length:256}, (_, x) => {
  for (let i = 0; i < 8; i++) x = (x >>> 1) ^ (x & 1 ? 0xedb88320 : 0)
  return x
})
function crc32(bytes) {
  let c = -1
  for (const b of bytes) c = (c >>> 8) ^ crcTable[(c ^ b) & 255]
  return ~c >>> 0
}
function crc16(bytes) {
  let c = 65535
  for (const b of bytes) {
    c ^= b << 8
    for (let i = 0; i < 8; i++) c = ((c << 1) ^ (c & 32768 ? 0x1021 : 0)) & 65535
  }
  return c
}

// K=7, generators 171 and 133 octal, six terminating zeros.
// Puncturing keeps both branches on even steps, only the first on odd ones.
function parity(x) {
  x ^= x >>> 4
  x ^= x >>> 2
  return (x ^ (x >>> 1)) & 1
}
const signA = Int8Array.from({length:128}, (_, i) => 1 - 2 * parity(i & 0o171))
const signB = Int8Array.from({length:128}, (_, i) => 1 - 2 * parity(i & 0o133))
const codedSize = (bytes, fast) => (bytes * 8 + 6) * (fast ? 1.5 : 2)
function encode(bytes, fast = false) {
  const bits = new Uint8Array(codedSize(bytes.length, fast))
  let state = 0, j = 0
  for (let i = 0; i < bytes.length * 8 + 6; i++) {
    state = ((state << 1) & 126) | ((bytes[i >> 3] >> (7 - (i & 7))) & 1)
    bits[j++] = signA[state] < 0
    if (!fast || !(i & 1)) bits[j++] = signB[state] < 0
  }
  return bits
}

// Soft decisions, positive = zero. Store only one predecessor byte per state.
function viterbi(soft, size, fast = false) {
  const steps = size * 8 + 6
  if (soft.length !== codedSize(size, fast)) throw Error('Invalid codeword size')
  const path = new Uint8Array(steps * 64)
  let prev = new Float32Array(64).fill(-Infinity), next = new Float32Array(64)
  prev[0] = 0
  for (let t = 0, j = 0; t < steps; t++) {
    const a = soft[j++], b = fast && t % 2 ? 0 : soft[j++]
    for (let s = 0; s < 64; s++) {
      const m = a * signA[s] + b * signB[s], p = s >> 1
      const left = prev[p] + m, right = prev[p+32] - m
      const take = right > left
      next[s] = take ? right : left
      path[t*64+s] = take ? p+32 : p
    }
    const tmp = prev
    prev = next
    next = tmp
  }
  const bytes = new Uint8Array(size)
  let state = 0
  for (let t = steps - 1; t >= 0; t--) {
    if (t < size * 8) bytes[t >> 3] |= (state & 1) << (7 - (t & 7))
    state = path[t*64+state]
  }
  const code = encode(bytes, fast)
  let corrected = 0
  for (let i = 0; i < code.length; i++) corrected += code[i] !== +(soft[i] < 0)
  return {bytes, corrected, coded: code.length}
}

// Deterministic Fisher-Yates permutation spreads bursts across trellis steps.
function shuffle(input, reverse = false) {
  const n = input.length, order = new Uint16Array(n)
  const out = reverse ? new Float32Array(n) : new Uint8Array(n)
  let seed=0xaef1235
  for (let i=0;i<n;i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
    const j=(seed>>>0)%(i+1)
    order[i]=order[j]; order[j]=i
  }
  let x=0xace1
  for (let i=0;i<n;i++) {
    x = (x >>> 1) ^ ((x & 1) ? 0xb400 : 0)
    if (reverse) out[order[i]] = x & 1 ? -input[i] : input[i]
    else out[i] = input[order[i]] ^ (x & 1)
  }
  return out
}

return {crc32,crc16,codedSize,encode,viterbi,shuffle}
})()
// modem/ofdm.js
const module1=(()=>{
const {fft}=module2
const {crc16, encode, viterbi, shuffle, codedSize}=module3

const RATE = 24000
// Each group of 9 adjacent bins contains one central pilot.
const profiles = {
  robust: {n:512, low:24, groups:10, q:false, fast:false, long:true, blocks:1},
  normal: {n:512, low:22, groups:14, q:true, fast:false, long:false, blocks:3},
  rapid:  {n:256, low:12, groups:11, q:true, fast:false, long:false, blocks:6},
  turbo:  {n:256, low:12, groups:11, q:true, fast:true, long:false, blocks:6}
}
const control = profiles.robust
const cp = p => p.n / (p.long ? 2 : 4)
const baud = p => RATE / (p.n + cp(p))
const rawRate = p => baud(p) * p.groups * (p.q ? 16 : 8)
const band = p => [p.low, p.low + p.groups*9-1].map(i => Math.round(i*RATE/p.n))
const MAX_PACKET = 1040
function validProfile(p) {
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

const chirp = Float32Array.from({length:768}, (_,i) =>
  0.42 * Math.sin(2*Math.PI*(950*i + 2800*i*i/768)/RATE) * Math.min(1,i/42,(767-i)/42))
const chirpPower = chirp.reduce((s,x)=>s+x*x,0)
const LEAD=240, GUARD=192, TAIL=288
function sectionLength(size,p) {
  const symbols=Math.ceil(codedSize(size,p.fast) / (p.groups * (p.q ? 16 : 8)))
  return (symbols+1)*(p.n+cp(p))
}
const HEAD = chirp.length + GUARD + sectionLength(8,control)
const samplesFor = (size,p) => LEAD + HEAD + sectionLength(size,p) + TAIL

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

function modulate(data, p=control) {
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
function findChirp(x, from=0, until=x.length) {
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
class Demodulator {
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
class Resampler {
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

return {RATE,profiles,control,cp,baud,rawRate,band,MAX_PACKET,validProfile,chirp,samplesFor,modulate,findChirp,Demodulator,Resampler}
})()
// protocol/frame.js
const module4=(()=>{
const {crc32}=module3

const T = Object.freeze({START:1,METADATA:2,DATA:3,ACK:4,NACK:5,COMPLETE:6,CONTROL:7})
const BLOCK=128
const LIMIT=32*1024*1024
const viewOf = b => new DataView(b.buffer,b.byteOffset,b.byteLength)
const equal = (a,b) => a.length===b.length && a.every((v,i)=>v===b[i])
const hex = b => Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
const digest = async b => new Uint8Array(await crypto.subtle.digest('SHA-256',b))

function frame(type,id,seq,body=new Uint8Array()) {
  if (!Number.isInteger(seq) || seq<0 || seq>0xffffffff || !id || type<1 || type>7 ||
    !(body instanceof Uint8Array) || body.length>1024) throw Error('Invalid frame')
  const packet=new Uint8Array(16+body.length), v=viewOf(packet)
  packet[0]=1; packet[1]=type
  v.setUint32(2,id); v.setUint32(6,seq); v.setUint16(10,body.length)
  packet.set(body,12)
  v.setUint32(packet.length-4,crc32(packet.subarray(0,-4)))
  return packet
}

function parse(packet) {
  if (!(packet instanceof Uint8Array) || packet.length<16 || packet.length>1040 ||
    packet[0]!==1 || packet[1]<1 || packet[1]>7) return null
  const v=viewOf(packet), id=v.getUint32(2)
  if (!id || v.getUint16(10)!==packet.length-16 ||
    v.getUint32(packet.length-4)!==crc32(packet.subarray(0,-4))) return null
  return {type:packet[1],id,seq:v.getUint32(6),body:packet.subarray(12,-4)}
}

function safeName(name) {
  const s=name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\\/:*?"<>|]/g,'_')
    .trim().replace(/^\.+|[. ]+$/g,'')
  return s || 'received.bin'
}
function metadata(file,hash,size,gzip,duplex) {
  const utf=new TextEncoder(), name=utf.encode(safeName(file.name)), mime=utf.encode(file.type||'application/octet-stream')
  if (name.length>767 || mime.length>180) throw Error('ファイル名または形式名が長すぎます。短くしてください。')
  const bytes=new Uint8Array(44+name.length+mime.length), v=viewOf(bytes)
  bytes[0]=+duplex | (+gzip<<1)
  v.setUint32(1,file.size); v.setUint32(5,size); bytes.set(hash,9)
  v.setUint16(41,name.length); bytes[43]=mime.length
  bytes.set(name,44); bytes.set(mime,44+name.length)
  return bytes
}
function readMeta(b) {
  if (b.length<45 || b[0]>3) return null
  const v=viewOf(b), size=v.getUint32(1), length=v.getUint32(5), n=v.getUint16(41), m=b[43]
  const gzip=!!(b[0]&2)
  if (size>LIMIT || length>LIMIT || !n || n>767 || m>180 || 44+n+m!==b.length ||
    (gzip ? !length || length>=size : length!==size)) return null
  const utf=new TextDecoder('utf-8',{fatal:true})
  try {
    const name=safeName(utf.decode(b.subarray(44,44+n)))
    const mime=utf.decode(b.subarray(44+n))
    if (!/^[\x20-\x7e]*$/.test(mime)) return null
    return {name,mime,size,length,gzip,duplex:!!(b[0]&1),hash:b.slice(9,41),count:Math.ceil(length/BLOCK)}
  } catch {return null}
}
async function prepare(file,{duplex=true,compress=true}={}) {
  if (file.size>LIMIT) throw Error('1 回に送れる上限は 32 MiB です。小さく分割してください。')
  let data=new Uint8Array(await file.arrayBuffer())
  const hash=await digest(data)
  const textLike=/^text\//i.test(file.type)||/\.(txt|json|xml|html?|js|csv|md|log|svg|css|yaml|py|ts)$/i.test(file.name)
  let gzip=false
  if (compress && textLike && file.size>=256 && typeof CompressionStream==='function') {
    try {
      const zipped=await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      if (zipped.byteLength+16<data.length) {data=new Uint8Array(zipped); gzip=true}
    } catch { /* Uncompressed transfer remains interoperable. */ }
  }
  const id=crypto.getRandomValues(new Uint32Array(1))[0] || 1
  const info=metadata(file,hash,data.length,gzip,duplex)
  const meta=readMeta(info)
  if (!meta) throw Error('ファイル情報を確認してください。')
  return {id,info,meta,data}
}
async function restore(meta,data) {
  if (data.length!==meta.length) throw Error('受信サイズが一致しません。')
  if (meta.gzip) {
    if (typeof DecompressionStream!=='function') throw Error('送信側で圧縮をオフにして再送してください。')
    const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const original=new Uint8Array(meta.size)
    let at=0
    for (;;) {
      const {value,done}=await reader.read()
      if (done) break
      if (at+value.length>original.length) {await reader.cancel(); throw Error('展開サイズが上限を超えました。')}
      original.set(value,at); at+=value.length
    }
    if (at!==meta.size) throw Error('展開後のサイズが一致しません。')
    data=original
  }
  if (!equal(await digest(data),meta.hash)) throw Error('SHA-256 が一致しません。受信をやり直してください。')
  return data
}

return {T,BLOCK,LIMIT,viewOf,equal,hex,digest,frame,parse,safeName,readMeta,prepare,restore}
})()
// workers/codec.js
const module0=(()=>{
const {Demodulator,Resampler,modulate}=module1
const {parse}=module4
let modem,converter
self.onmessage=({data})=>{
  try {
    if (data.rate) {
      converter=new Resampler(data.rate)
      modem=new Demodulator(({bytes,corrected,coded,snr,sync,points,p})=>{
        const valid=!!parse(bytes)
        self.postMessage({bytes,corrected,coded,snr,sync,points,p,valid},[bytes.buffer])
      })
    } else if (data.samples) {
      modem.push(converter.feed(data.samples))
    } else if (data.packet) {
      const pcm=modulate(data.packet,data.p)
      self.postMessage({pcm},[pcm.buffer])
    }
  } catch (e) { self.postMessage({error:e.message}) }
}

return {}
})()
})()