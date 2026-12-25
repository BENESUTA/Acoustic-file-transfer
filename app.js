(()=>{
'use strict'
// protocol/coding.js
const module2=(()=>{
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
// protocol/frame.js
const module1=(()=>{
const {crc32}=module2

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
// modem/fft.js
const module5=(()=>{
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
// modem/ofdm.js
const module4=(()=>{
const {fft}=module5
const {crc16, encode, viterbi, shuffle, codedSize}=module2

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
// protocol/transfer.js
const module3=(()=>{
const {T,BLOCK,viewOf,equal,frame,parse,readMeta,restore}=module1
const {control,profiles,samplesFor,RATE,validProfile}=module4

const names=['robust','normal','rapid','turbo']
const windows=[6,18,24,30]
const maskFor=count=>2**count-1
const clampByte=x=>Math.max(0,Math.min(255,Math.round(x)))

// Accept one session at a time. Every reply is solicited by a numbered poll.
class Receiver {
  constructor() {
    this.id=null; this.received=0; this.missing=0; this.seen=0; this.verified=null
    this.quality=null
  }
  async accept(packet, stats={}) {
    const f=parse(packet)
    if (!f || (this.id && this.id!==f.id)) return null
    const {type,id,seq,body}=f
    if (type===T.START || type===T.METADATA) {
      if (this.id || seq!==0) return null
      const meta=readMeta(body)
      if (!meta) return null
      if (meta.gzip && typeof DecompressionStream!=='function') throw Error('送信側で圧縮をオフにしてください。')
      this.meta=meta; this.id=id
      this.data=new Uint8Array(meta.length); this.got=new Uint8Array(meta.count)
      this.measure(stats)
      if (!meta.count) await this.verify()
      return null
    }
    if (!this.id) return null
    if (type===T.DATA && !this.verified) {
      const end=seq*BLOCK+body.length
      if (!body.length || end>this.meta.length || (body.length%BLOCK && end!==this.meta.length)) return null
      this.measure(stats)
      for (let j=0;j<body.length;j+=BLOCK) {
        const index=seq+j/BLOCK
        this.seen=Math.max(this.seen,index+1)
        if (this.got[index]) continue
        this.got[index]=1
        const part=body.subarray(j,j+BLOCK)
        this.data.set(part,index*BLOCK)
        this.received+=part.length
      }
      this.missing=this.seen-Math.ceil(this.received/BLOCK)
      if (this.received===this.meta.length) await this.verify()
      return null
    }
    if (type!==T.CONTROL || !this.meta.duplex || body.length!==3) return null
    const count=body[0]
    if (count>30 || seq+count>this.meta.count || (!count && seq)) return null
    let mask=0
    for (let i=0;i<count;i++) if (!this.got[seq+i]) mask|=1<<i
    this.seen=Math.max(this.seen,seq+count)
    this.missing=this.seen-Math.ceil(this.received/BLOCK)
    const ack=new Uint8Array(this.verified?17:9)
    ack.set(body.subarray(1)); viewOf(ack).setUint32(2,mask)
    const {snr,ber,sync}=this.quality
    ack[6]=clampByte(snr+32); ack[7]=clampByte(ber*1000); ack[8]=clampByte(sync*255)
    if (this.verified) ack.set(this.meta.hash.subarray(0,8),9)
    return frame(this.verified?T.COMPLETE:mask?T.NACK:T.ACK,id,seq,ack)
  }
  measure({snr=15,corrected=0,coded=1,sync=1}) {
    const q={snr,ber:corrected/coded,sync}
    if (this.quality) for (const k in q) q[k]=0.65*this.quality[k]+0.35*q[k]
    this.quality=q
  }
  async verify() {
    this.verified=await restore(this.meta,this.data)
    this.data=null
  }
}

class Adaptation {
  constructor(){ this.level=1; this.good=0; this.cool=0 }
  observe({mask,snr,ber,sync},count=1) {
    // One isolated lost packet with otherwise clean telemetry is often a
    // transient interruption. Retry it once at the current modulation.
    let holes=0
    for (let bits=mask;bits;bits&=bits-1) holes++
    if (mask && holes/count<=0.2 && !this.cool && snr>=9 && ber<0.025 && sync>=0.42) {
      this.good=0; this.cool=2
      return
    }
    if (mask || ber>0.055 || snr<7 || sync<0.28) {
      this.level=Math.max(0,this.level-1); this.good=0; this.cool=2
    } else if (this.cool) this.cool--
    else if (snr>=(this.level>=2?19:13) && ber<0.012 && sync>0.48) {
      if (++this.good>=2) {this.level=Math.min(3,this.level+1); this.good=0; this.cool=1}
    } else this.good=0
  }
}

function packetBlocks(p) {
  if (!validProfile(p)) throw Error('周波数帯域とシンボルレートの組み合わせを確認してください。')
  for (let k=Math.min(8,p.blocks);k>0;k--) {
    if (samplesFor(k*BLOCK+16,p)<RATE*2.5) return k
  }
  if (samplesFor(BLOCK+16,p)<RATE*6) return 1
  throw Error('帯域幅を広げてください。')
}

function estimate(length,p,duplex=true,repeats=2) {
  const per=packetBlocks(p)*BLOCK
  const data=Math.floor(length/per)*samplesFor(per+16,p)+(length%per?samplesFor(length%per+16,p):0)
  const cycles=Math.ceil(length/(BLOCK*(windows[names.findIndex(k=>profiles[k]===p)]||18)))
  const start=samplesFor(96,control)
  const round=(samplesFor(19,control)+samplesFor(25,control))/RATE+0.32
  return duplex?(start+data)/RATE+(1+cycles)*round:repeats*(data+2*start)/RATE
}

function feedback(packet,file,seq,token,count) {
  const f=parse(packet)
  if (!f || f.id!==file.id || seq!==f.seq || ![T.ACK,T.NACK,T.COMPLETE].includes(f.type)) return null
  const b=f.body, complete=f.type===T.COMPLETE
  if (b.length!==(complete?17:9) || viewOf(b).getUint16(0)!==token) return null
  const mask=viewOf(b).getUint32(2)
  if (mask>maskFor(count) || !!mask!==(f.type===T.NACK) ||
    (complete && !equal(b.subarray(9),file.meta.hash.subarray(0,8)))) return null
  return {mask,complete,snr:b[6]-32,ber:b[7]/1000,sync:b[8]/255}
}

// io.play waits for the end of the sound. io.wait resolves only a matching reply.
async function transmit(file,io,{mode='auto',custom,repeats=2}={}) {
  const {id,meta,info,data}=file, auto=new Adaptation()
  const selected=()=> mode==='custom'? custom : profiles[mode==='auto'?names[auto.level]:mode]
  const status={bytes:0,retries:0,polls:0,loss:0,rounds:0,pass:1}
  const update=()=>io.progress?.({...status,p:selected()})
  let token=0
  async function send(type,seq,body,p=control) {
    await io.checkpoint?.()
    await io.play(frame(type,id,seq,body),p,type)
  }
  async function poll(base,count) {
    for (let attempt=0;attempt<3;attempt++) {
      token=(token+1)&65535
      status.polls++
      if (attempt) {status.retries++; update()}
      await send(T.CONTROL,base,new Uint8Array([count,token>>8,token]))
      const result=await io.wait(packet=>feedback(packet,file,base,token,count),2400)
      if (result) return result
      if (!count && attempt===1) {status.retries++; await send(T.START,0,info)}
    }
    throw Error('応答がありません。相手の受信状態と両端末の音量を確認するか、一方向を選んでください。')
  }
  async function batch(base,count,mask,p,repeat) {
    const limit=packetBlocks(p)
    for (let i=0;i<count;) {
      if (!(mask & (1<<i))) {i++; continue}
      const first=i
      while (i<count && (mask & (1<<i)) && i-first<limit) i++
      const seq=base+first, end=Math.min(data.length,(base+i)*BLOCK)
      if (repeat) status.retries++
      await send(T.DATA,seq,data.subarray(seq*BLOCK,end),p)
      if (!repeat) status.bytes=end
      update()
    }
  }
  update()
  if (!meta.duplex) {
    for (let pass=1;pass<=repeats;pass++) {
      status.pass=pass; status.bytes=0; update()
      await send(T.START,0,info)
      await send(T.METADATA,0,info)
      for (let base=0;base<meta.count;base+=24) {
        const n=Math.min(24,meta.count-base)
        await batch(base,n,maskFor(n),selected(),false)
      }
    }
    return {...status,confirmed:false}
  }
  await send(T.START,0,info)
  const handshake=await poll(0,0)
  if (handshake.complete) return {...status,bytes:meta.length,confirmed:true}
  if (mode==='auto' && (handshake.snr<11 || handshake.ber>0.025 || handshake.sync<0.35)) auto.level=0
  for (let base=0;base<meta.count;) {
    const level=mode==='auto'?auto.level:names.indexOf(mode)
    const n=Math.min(windows[level]||18,meta.count-base)
    let mask=maskFor(n)
    for (let round=0;mask;round++) {
      if (round>=6) throw Error('再送の上限に達しました。端末を近づけて安定モードをお試しください。')
      await batch(base,n,mask,round>=2?control:selected(),round>0)
      const result=await poll(base,n)
      if (result.complete) return {...status,bytes:meta.length,confirmed:true}
      mask=result.mask
      status.rounds++
      if (mask) status.loss++
      if (mode==='auto') auto.observe(result,n)
      update()
    }
    base+=n
  }
  // A plain ACK never authorizes reporting a verified file.
  throw Error('受信側の SHA-256 確認が届きませんでした。')
}

return {Receiver,Adaptation,packetBlocks,estimate,transmit}
})()
// audio/port.js
const module6=(()=>{
const {RATE,chirp}=module4
const AudioEngine = globalThis.AudioContext || globalThis.webkitAudioContext

function audioError(e) {
  if (!globalThis.isSecureContext) return 'HTTPS または localhost で開いてください。ローカルの HTML ではマイクを使えない場合があります。'
  const messages={
    NotAllowedError:'マイクまたは音声の使用が拒否されました。ブラウザと端末の設定で許可してから再開してください。',
    SecurityError:'ブラウザの権限を確認し、ページを直接開いてください。',
    NotFoundError:'音声デバイスが見つかりません。端末に接続して「既定」を選んでください。',
    NotReadableError:'マイクを開けません。他の通話・録音アプリを閉じてください。',
    OverconstrainedError:'選択した入力設定を使えません。デバイスやサンプルレートを「自動」に戻してください。'
  }
  return messages[e.name] || e.message || String(e)
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function stopped() {return new DOMException('停止しました','AbortError')}
class SoundPort {
  constructor(settings,onFrame,onError,onState) {
    this.settings=settings
    this.onFrame=onFrame; this.onError=onError; this.onState=onState
    this.urls=[]; this.pending=[]; this.stopped=false
  }
  asset(name) {
    const src=globalThis.sonoraEmbedded?.[name]
    if (!src) return './'+name+'.js'
    const url=URL.createObjectURL(new Blob([src],{type:'text/javascript'}))
    this.urls.push(url)
    return url
  }
  check() {if (this.stopped) throw stopped()}
  async open(input) {
    if (!AudioEngine) throw Error('Web Audio に対応したブラウザで開いてください。')
    const s=this.settings
    const ctx=this.ctx=new AudioEngine({latencyHint:'interactive'})
    ctx.onstatechange=()=>{if (!this.stopped) this.onState?.(ctx.state)}
    await ctx.resume()
    this.check()
    this.monitor=ctx.createAnalyser()
    this.monitor.fftSize=2048; this.monitor.smoothingTimeConstant=0.52
    this.output=ctx.createGain(); this.output.gain.value=s.volume
    this.output.connect(ctx.destination)
    this.output.connect(this.monitor)
    if (s.sink && ctx.setSinkId) {
      try {await ctx.setSinkId(s.sink)} catch {throw Error('出力を切り替えられません。既定のスピーカーを選択してください。')}
    }
    this.check()
    this.worker=new Worker(this.asset('codec'))
    this.worker.onerror=()=>this.onError(Error('音声処理を開始できません。ページを再読み込みしてください。'))
    this.worker.onmessage=({data})=>{
      if (this.stopped) return
      if (data.error) {this.onError(Error(data.error)); return}
      if (data.pcm) {this.encoder?.resolve(data.pcm); this.encoder=null;return}
      if (!this.speaking) {
        if (data.valid && this.waiter) {
          const result=this.waiter.match(data.bytes)
          if (result) this.waiter.resolve(result)
        }
        this.onFrame(data)
      }
    }
    if (input) await this.startInput()
    this.check()
    if (ctx.state!=='running') this.onState?.(ctx.state)
  }
  async startInput() {
    const {ctx,settings:s}=this
    if (!navigator.mediaDevices?.getUserMedia) throw Error('マイクが使えません。HTTPS のページを Safari または Chrome で直接開いてください。')
    const device=s.mic?{deviceId:{exact:s.mic}}:{}
    const request={...device,channelCount:{ideal:s.channels},echoCancellation:{ideal:s.echo},
      noiseSuppression:{ideal:s.noise},autoGainControl:{ideal:s.agc}}
    if (s.rate) request.sampleRate={ideal:s.rate}
    let stream
    try {stream=await navigator.mediaDevices.getUserMedia({audio:request})}
    catch(e) {
      if (!['OverconstrainedError','TypeError'].includes(e.name)) throw e
      stream=await navigator.mediaDevices.getUserMedia({audio:Object.keys(device).length?device:true})
    }
    if (this.stopped) {stream.getTracks().forEach(t=>t.stop());throw stopped()}
    this.stream=stream
    const track=stream.getAudioTracks()[0]
    this.actual=track.getSettings?.() || {}
    track.onended=()=>{if (!this.stopped) this.onError(Error('マイクが切断されました。再接続してください。'))}
    const source=ctx.createMediaStreamSource(stream)
    const filter=ctx.createBiquadFilter()
    filter.type='highpass'; filter.frequency.value=300; filter.Q.value=0.707
    this.input=ctx.createGain(); this.input.gain.value=s.gain
    source.connect(filter).connect(this.input)
    this.input.connect(this.monitor)
    this.worker.postMessage({rate:ctx.sampleRate})
    const streamChunk=samples=>{
      if (!this.stopped && !this.speaking) this.worker.postMessage({samples},[samples.buffer])
    }
    if (ctx.audioWorklet && globalThis.AudioWorkletNode) {
      try {
        await ctx.audioWorklet.addModule(this.asset('capture'))
        this.check()
        this.tap=new AudioWorkletNode(ctx,'sonora-capture',{outputChannelCount:[1]})
        this.tap.port.onmessage=e=>streamChunk(e.data)
        this.tap.onprocessorerror=()=>this.onError(Error('音声入力が中断されました。もう一度開始してください。'))
        this.pipeline='AudioWorklet'
      } catch { this.check() }
    }
    if (!this.tap) {
      if (!ctx.createScriptProcessor) throw Error('音声入力に対応したブラウザを使用してください。')
      this.tap=ctx.createScriptProcessor(2048,1,1)
      this.tap.onaudioprocess=e=>streamChunk(e.inputBuffer.getChannelData(0).slice())
      this.pipeline='ScriptProcessor'
    }
    const mute=ctx.createGain()
    mute.gain.value=0
    this.input.connect(this.tap).connect(mute).connect(ctx.destination)
  }
  async play(packet,p) {
    this.check()
    const pcm=await new Promise((resolve,reject)=>{
      this.encoder={resolve,reject}
      this.worker.postMessage({packet,p})
    })
    return this.speak(pcm)
  }
  async test() {
    const x=new Float32Array(RATE*0.48)
    for (let i=0;i<3;i++) x.set(chirp,1000+i*3600)
    await this.speak(x)
  }
  async speak(pcm) {
    this.check()
    const ctx=this.ctx, buffer=ctx.createBuffer(1,pcm.length,RATE)
    buffer.copyToChannel(pcm,0)
    const node=this.source=ctx.createBufferSource()
    node.buffer=buffer
    node.connect(this.output)
    this.speaking=true
    if (this.input) this.input.gain.value=0
    await new Promise((resolve,reject)=>{
      this.playing={reject}
      node.onended=resolve
      node.start()
    })
    this.playing=null; this.check()
    this.speaking=false
    if (this.input) {
      this.input.gain.value=this.settings.gain
      this.worker.postMessage({rate:ctx.sampleRate})
    }
    node.disconnect()
    this.source=null
  }
  wait(match,ms) {
    this.check()
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(null),ms)
      const finish=value=>{clearTimeout(timer);this.waiter=null;resolve(value)}
      this.waiter={match,resolve:finish,reject,timer}
    })
  }
  close() {
    if (this.stopped) return
    this.stopped=true
    const e=stopped()
    for (const task of [this.waiter,this.encoder,this.playing]) task?.reject(e)
    clearTimeout(this.waiter?.timer)
    this.stream?.getTracks().forEach(t=>t.stop())
    this.worker?.terminate()
    if (this.tap?.port) this.tap.port.close()
    try {this.source?.stop()} catch {}
    this.ctx?.close().catch(()=>{})
    this.urls.forEach(url=>URL.revokeObjectURL(url))
  }
}

return {AudioEngine,audioError,delay,SoundPort}
})()
// ui/display.js
const module8=(()=>{
const $=id=>document.getElementById(id)
function size(n) {
  if (n>=1048576) return (n/1048576).toFixed(2)+' MiB'
  if (n>=1024) return (n/1024).toFixed(1)+' KiB'
  return Math.round(n)+' B'
}
function duration(sec) {
  if (!Number.isFinite(sec)) return '—'
  sec=Math.max(0,Math.ceil(sec))
  const pad=x=>String(x).padStart(2,'0')
  return (sec>=3600?Math.floor(sec/3600)+':':'')+pad(Math.floor(sec/60)%60)+':'+pad(sec%60)
}
function icons() {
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
class Display {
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

return {$,size,duration,icons,Display}
})()
// preview/preview.js
const module7=(()=>{
const {hex}=module1
const {$,size}=module8

let urls=[], generation=0
function local(blob) {
  const url=URL.createObjectURL(blob)
  urls.push(url)
  return url
}
function clearPreview() {
  generation++
  $('preview').replaceChildren()
  $('save').removeAttribute('href')
  $('result').hidden=true
  urls.forEach(url=>URL.revokeObjectURL(url))
  urls=[]
}
function detect(bytes,name,mime='') {
  const starts=(...a)=>a.every((v,i)=>bytes[i]===v)
  const ascii=(s,i=0)=>[...s].every((v,j)=>bytes[i+j]===v.charCodeAt(0))
  if (/\.(html?|xhtml|svg|xml|[cm]?js|ts|css|py|json|csv|txt|log|md|yml|yaml|sh|php)$/i.test(name)) return 'text/plain'
  if (starts(137,80,78,71,13,10,26,10)) return 'image/png'
  if (starts(255,216,255)) return 'image/jpeg'
  if (ascii('GIF89a') || ascii('GIF87a')) return 'image/gif'
  if (ascii('RIFF') && ascii('WEBP',8)) return 'image/webp'
  if (ascii('RIFF') && ascii('WAVE',8)) return 'audio/wav'
  if (ascii('ftyp',4)) {
    if (ascii('avif',8) || ascii('avis',8)) return 'image/avif'
    return ascii('M4A ',8) || /\.m4a$/i.test(name)?'audio/mp4':'video/mp4'
  }
  if (ascii('OggS')) return 'audio/ogg'
  if (ascii('ID3') || (bytes[0]===255 && (bytes[1]&0xe0)===0xe0)) return 'audio/mpeg'
  if (starts(26,69,223,163)) return /^audio\/webm(?:;|$)/i.test(mime)?'audio/webm':'video/webm'
  if (ascii('%PDF-')) return 'application/pdf'
  return ''
}
function action(label,fn) {
  const button=document.createElement('button')
  button.className='sub'; button.textContent=label; button.onclick=fn
  $('preview').append(button)
}
async function showPreview(meta,bytes) {
  clearPreview()
  const token=generation
  const blob=new Blob([bytes],{type:'application/octet-stream'})
  $('result').hidden=false
  $('resultName').textContent=meta.name+' · '+size(meta.size)+' · '+meta.mime
  $('hash').textContent='SHA-256 '+hex(meta.hash)
  $('save').href=local(blob); $('save').download=meta.name
  const type=detect(bytes,meta.name,meta.mime)
  const zone=$('preview')
  const fallback='この形式はプレビューできません。保存して開いてください。'
  if (type==='text/plain'||(!type && /^text\//i.test(meta.mime))) {
    const cap=128*1024
    const str=await blob.slice(0,cap).text()
    if(token!==generation)return
    const pre=document.createElement('pre')
    pre.textContent=str
    action('表示範囲をコピー',async e=>{
      const b=e.currentTarget
      try {await navigator.clipboard.writeText(str); b.textContent='コピーしました'}
      catch {b.textContent='本文を選択してコピーしてください'}
    })
    if(bytes.length>cap) zone.append('先頭 128 KiB を表示')
    zone.append(pre)
  } else if(type.startsWith('audio/')||type.startsWith('video/')||type.startsWith('image/')) {
    const image=type.startsWith('image/')
    const node=document.createElement(image?'img':type.split('/')[0])
    if (image) {
      node.alt=meta.name
      let scale=1
      const zoom=n=>{scale=Math.max(.25,Math.min(6,scale*n));node.width=Math.round(scale*Math.min(zone.clientWidth,node.naturalWidth||zone.clientWidth));node.classList.add('zoomed')}
      action('縮小',()=>zoom(0.8));action('拡大',()=>zoom(1.25))
    } else {node.controls=true;node.preload='metadata';node.playsInline=true}
    node.onerror=()=>{if(token===generation)zone.textContent=fallback}
    node.src=local(blob.slice(0,blob.size,type))
    zone.append(node)
  } else zone.textContent=type==='application/pdf'?'PDF は保存後に端末のビューアで開いてください。':fallback
}

return {clearPreview,detect,showPreview}
})()
// audio/wav.js
const module10=(()=>{
const {Resampler}=module4
const {AudioEngine}=module6

// Voice-only fallback for browsers with Web Audio but no MediaRecorder.
// Keep 16-bit PCM for player compatibility, at 8 kHz to limit transfer time.
const rate=8000
function pcm16(samples) {
  const data=new DataView(new ArrayBuffer(samples.length*2))
  for(let i=0;i<samples.length;i++) {
    data.setInt16(2*i,Math.max(-32768,Math.min(32767,Math.round(samples[i]*32768))),true)
  }
  return data.buffer
}
function wavHeader(length) {
  const buf=new ArrayBuffer(44), data=new DataView(buf)
  const label=(offset,s)=>new Uint8Array(buf,offset,4).set(new TextEncoder().encode(s))
  label(0,'RIFF')
  data.setUint32(4,length+36,true)
  label(8,'WAVE')
  label(12,'fmt ')
  data.setUint32(16,16,true)
  data.setUint16(20,1,true)
  data.setUint16(22,1,true)
  data.setUint32(24,rate,true)
  data.setUint32(28,rate*2,true)
  data.setUint16(32,2,true)
  data.setUint16(34,16,true)
  label(36,'data')
  data.setUint32(40,length,true)
  return buf
}
function canRecordWav() {
  return !!AudioEngine?.prototype.createScriptProcessor
}

class WaveCapture {
  constructor() {
    // Start the audio context on the button tap, before the permission prompt.
    this.ctx=new AudioEngine()
    this.ready=this.ctx.resume()
  }
  async connect(stream,append) {
    await this.ready
    if(this.closed)return
    const ctx=this.ctx, resampler=new Resampler(ctx.sampleRate,rate)
    const input=ctx.createMediaStreamSource(stream)
    const filter=ctx.createBiquadFilter()
    filter.type='lowpass'
    filter.frequency.value=3200
    filter.Q.value=0.707
    const tap=this.tap=ctx.createScriptProcessor(1024,1,1)
    tap.onaudioprocess=e=>{
      if(!this.closed)append(pcm16(resampler.feed(e.inputBuffer.getChannelData(0))))
    }
    const mute=ctx.createGain()
    mute.gain.value=0
    input.connect(filter).connect(tap).connect(mute).connect(ctx.destination)
  }
  close() {
    if(this.closed)return
    this.closed=true
    if(this.tap) {this.tap.onaudioprocess=null;this.tap.disconnect()}
    this.ctx.close().catch(()=>{})
  }
}

return {pcm16,wavHeader,canRecordWav,WaveCapture}
})()
// audio/recording.js
const module11=(()=>{
const {WaveCapture,wavHeader}=module10
const {LIMIT}=module1

const types=['audio/mp4','audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/webm']
const extensions={'audio/mp4':'m4a','audio/x-m4a':'m4a','audio/webm':'webm','audio/ogg':'ogg','audio/wav':'wav','audio/aac':'aac','audio/mpeg':'mp3'}

function recorderFor(stream,Recorder=globalThis.MediaRecorder) {
  // WebKit commonly supports AAC in MP4. Use the browser's own encoder when
  // it does not report a supported container or rejects a bitrate hint.
  for(const mimeType of types) {
    if(!Recorder.isTypeSupported?.(mimeType)) continue
    try {return new Recorder(stream,{mimeType,audioBitsPerSecond:24000})}
    catch(e) {if(e.name!=='NotSupportedError' && e.name!=='TypeError') throw e}
  }
  return new Recorder(stream)
}

function recordingFile(parts,mime,date=new Date()) {
  const type=(parts.find(p=>p.type)?.type || mime || '').toLowerCase().split(';')[0].trim()
  const ext=extensions[type]
  if(!ext) throw Error('録音形式を判定できません。端末に保存済みの音声を選んでください。')
  const pad=n=>String(n).padStart(2,'0')
  const stamp=date.getFullYear()+pad(date.getMonth()+1)+pad(date.getDate())+'-'+pad(date.getHours())+pad(date.getMinutes())+pad(date.getSeconds())
  const file=new File(parts,'録音-'+stamp+'.'+ext,{type})
  if(!file.size) throw Error('音声を記録できませんでした。もう一度録音してください。')
  if(file.size>LIMIT) throw Error('録音が 32 MiB を超えました。短く録り直してください。')
  return file
}

function release(stream) {
  stream?.getTracks().forEach(t=>t.stop())
}

// One capture per instance. Cancel may arrive while the OS permission prompt
// is still open, or between stop() and the asynchronous final data event.
class Recording {
  constructor({started,done,failed}) {
    this.started=started; this.done=done; this.failed=failed
    this.parts=[]; this.bytes=0
  }
  async start(deviceId) {
    const options={channelCount:{ideal:1}}
    if(deviceId) options.deviceId={exact:deviceId}
    try {
      if(typeof MediaRecorder!=='function') {
        this.wave=new WaveCapture()
        this.wave.ready.catch(e=>this.fail(e))
      }
      const stream=await navigator.mediaDevices.getUserMedia({audio:options})
      if(this.closed) {release(stream);return}
      this.stream=stream
      for(const track of stream.getAudioTracks())track.onended=()=>this.stop()
      if(this.wave) {
        await this.wave.connect(stream,chunk=>this.append(chunk,chunk.byteLength))
        if(!this.closed)this.started()
        return
      }
      const recorder=this.recorder=recorderFor(stream)
      recorder.ondataavailable=e=>this.append(e.data,e.data.size)
      recorder.onerror=e=>this.fail(e.error||Error('録音中にエラーが発生しました。'))
      recorder.onstop=()=>this.finalize(recorder.mimeType)
      recorder.start(1000)
      this.started()
    }catch(e){this.fail(e)}
  }
  append(chunk,size) {
    if(this.closed || !size)return
    this.bytes+=size
    if(this.bytes>LIMIT) {this.fail(Error('録音が 32 MiB を超えました。短く録り直してください。'));return}
    this.parts.push(chunk)
    if(this.bytes>=LIMIT-256*1024)this.stop()
  }
  finalize(mime) {
    if(this.closed)return
    let file
    try {file=recordingFile(this.parts,mime)}
    catch(e) {this.fail(e);return}
    this.close()
    this.done(file)
  }
  stop() {
    if(this.closed || this.stopping || !this.stream)return
    this.stopping=true
    try {
      if(this.wave) {
        if(this.bytes)this.parts.unshift(wavHeader(this.bytes))
        this.finalize('audio/wav')
        return
      }
      if(this.recorder.state!=='inactive')this.recorder.stop()
      release(this.stream)
    }catch(e){this.fail(e)}
  }
  fail(error) {
    if(this.closed)return
    this.close()
    this.failed(error)
  }
  close() {
    this.closed=true
    this.wave?.close()
    if(this.recorder && this.recorder.state!=='inactive') {
      try {this.recorder.stop()} catch {}
    }
    release(this.stream)
    this.parts.length=0
  }
}

return {recorderFor,recordingFile,Recording}
})()
// ui/settings.js
const module12=(()=>{
const {$}=module8
const {AudioEngine}=module6
const {profiles,band,RATE,rawRate}=module4
const {packetBlocks}=module3

function settings() {
  const mode=$('mode').value, n=+$('symbol').value
  const low=Math.round(+$('low').value*n/RATE)
  const groups=Math.round(((+$('high').value)*n/RATE-low+1)/9)
  const custom={n,low,groups,q:$('mod').value==='q',long:false,fast:!!+$('fec').value,blocks:+$('blocks').value}
  const p=mode==='custom'?custom:profiles[mode==='auto'?'normal':mode]
  return {mode,p,custom,duplex:$('link').value==='two',repeats:+$('repeats').value,
    compress:$('compress').checked,reply:$('reply').value==='yes',
    volume:+$('volume').value/100,gain:+$('gain').value,mic:$('micDevice').value,sink:$('sink').value,
    channels:+$('channels').value,rate:+$('rate').value,
    echo:$('echo').checked,noise:$('noise').checked,agc:$('agc').checked}
}
function actualSettings(port) {
  const a=port.actual, s=port.settings
  const flag=v=>v===undefined?'?':v?'オン':'オフ'
  const actual=port.ctx.sampleRate+' Hz (Web Audio)'
  if (!a) return actual+' · マイクなし'
  return actual+' · '+port.pipeline+' · マイク '+(a.sampleRate||'不明')+' Hz / '+(a.channelCount||'?')+' ch · エコー除去 '+flag(a.echoCancellation)+' / ノイズ抑制 '+flag(a.noiseSuppression)+' / 自動ゲイン '+flag(a.autoGainControl)+' · 入力 '+s.gain+' 倍'
}
async function deviceList() {
  if (!navigator.mediaDevices?.enumerateDevices) return
  const list=await navigator.mediaDevices.enumerateDevices()
  for(const id of ['micDevice','input','sink']) {
    const el=$(id), val=el.value
    el.length=1
    const kind=id==='sink'?'audiooutput':'audioinput'
    for(const d of list) if(d.kind===kind && d.deviceId && d.deviceId!=='default') {
      el.add(new Option(d.label||'デバイス '+el.length,d.deviceId))
    }
    if([...el.options].some(o=>o.value===val)) el.value=val
  }
}
function configure(change,volume,fail) {
  const available=navigator.mediaDevices?.getSupportedConstraints?.()||{}
  for (const [id,k] of Object.entries({echo:'echoCancellation',noise:'noiseSuppression',agc:'autoGainControl',channels:'channelCount',rate:'sampleRate'})) {
    if(!available[k]) $(id).disabled=true
  }
  if (!AudioEngine?.prototype.setSinkId) {
    $('sink').disabled=true; $('sink').options[0].text='システムで選択'
  }
  $('help').onclick=()=>$('guide').showModal()
  $('settings').onclick=()=>$('options').showModal()
  document.querySelectorAll('.close').forEach(el=>el.onclick=()=>el.closest('dialog').close())
  $('input').onchange=()=>$('micDevice').value=$('input').value
  $('micDevice').onchange=()=>$('input').value=$('micDevice').value
  $('devices').onclick=async()=>{
    let stream
    try {
      stream=await navigator.mediaDevices.getUserMedia({audio:true})
      await deviceList()
      $('actual').textContent='一覧を更新しました。転送開始後に実際の設定を表示します。'
    } catch(e){$('options').close();fail(e)}
    finally {stream?.getTracks().forEach(t=>t.stop())}
  }
  $('gain').oninput=()=>$('gainLabel').textContent=(+$('gain').value).toFixed(1)+' 倍'
  $('volume').oninput=()=>{
    $('volumeLabel').textContent=$('volume').value+'%'
    volume(+$('volume').value/100)
  }
  function customUpdate() {
    const {custom}=settings()
    try {
      const n=packetBlocks(custom)
      $('actualCustom').textContent='実際の帯域 '+band(custom).join(' ～ ')+' Hz · '+rawRate(custom)+' bit/s · 最大 '+n*128+' B'
      $('apply').disabled=false
    } catch(e){$('actualCustom').textContent=e.message;$('apply').disabled=true}
  }
  for(const id of ['low','high','center','width','symbol','mod','fec','blocks']) {
    $(id).onchange=()=>{
      if (id==='low'||id==='high') {
        $('center').value=(+$('low').value + +$('high').value)/2
        $('width').value=+$('high').value - +$('low').value
      } else if(id==='center'||id==='width') {
        $('low').value=+$('center').value-+$('width').value/2
        $('high').value=+$('center').value + +$('width').value/2
      }
      customUpdate();change()
    }
  }
  $('mode').onchange=()=>{
    if ($('mode').value==='custom') {$('customBox').open=true;$('options').showModal()}
    change()
  }
  for(const id of ['link','repeats','compress']) $(id).onchange=change
  $('apply').onclick=()=>{$('mode').value='custom';$('options').close();change()}
  customUpdate()
  deviceList().catch(()=>{})
}

return {settings,actualSettings,deviceList,configure}
})()
// ui/file-source.js
const module9=(()=>{
const {canRecordWav}=module10
const {Recording}=module11
const {audioError}=module6
const {$,size,duration}=module8
const {settings}=module12
const {estimate}=module3

// A web page cannot add individual commands to the system's iOS picker.
// Keep native selection on its own user gesture, including on Safari.
function fileSource(choose) {
  const sheet=$('fileSource'),player=$('recordPlayer')
  const supported=globalThis.isSecureContext && navigator.mediaDevices?.getUserMedia &&
    (typeof MediaRecorder==='function' || canRecordWav()) && typeof sheet.showModal==='function'
  const native=()=>$('file').click()
  if(!supported)return native
  $('dropText').textContent=matchMedia('(pointer: coarse)').matches?
    '端末のファイル・その場で録音':'その場で録音・ドラッグ＆ドロップにも対応'
  let capture=null,timer,url,clip
  function clear() {
    clearInterval(timer)
    capture?.close()
    capture=null
    if(url) {
      player.pause()
      player.removeAttribute('src')
      player.load()
      URL.revokeObjectURL(url)
    }
    url=null;clip=null
  }
  function view(step,message='') {
    sheet.dataset.step=step
    $('sourceTitle').textContent=({choose:'送信するファイル',waiting:'マイクを準備中',recording:'録音中',saving:'録音を処理中',review:'録音を確認'})[step]
    $('sourceChoices').hidden=step!=='choose'
    $('recordLive').hidden=!['recording','waiting','saving'].includes(step)
    $('recordStop').hidden=step!=='recording'
    $('recordReview').hidden=step!=='review'
    $('recordError').textContent=message
    $('recordError').hidden=!message
  }
  function review(file) {
    clearInterval(timer)
    clip=file
    url=URL.createObjectURL(file)
    player.src=url
    const s=settings()
    let info=size(file.size)+' · '+file.name.split('.').pop().toUpperCase()
    try {info+=' · 送信目安 '+duration(estimate(file.size,s.p,s.duplex,s.repeats))}catch {}
    $('recordInfo').textContent=info
    view('review')
  }
  function record() {
    clear()
    view('waiting')
    $('recordTimer').textContent='00:00'
    const session=capture=new Recording({
      started() {
        view('recording')
        const start=performance.now()
        timer=setInterval(()=>{
          $('recordTimer').textContent=duration(Math.floor((performance.now()-start)/1000))
        },250)
      },
      done:review,
      failed(error) {
        clear()
        const reason=error.name==='NotAllowedError'?
          '録音にはマイクの許可が必要です。Safari のWebサイト設定か端末のマイク設定を確認してください。':audioError(error)
        view('choose',reason)
      }
    })
    session.start(settings().mic)
  }
  function finish() {
    if(!capture || sheet.dataset.step!=='recording')return
    clearInterval(timer)
    view('saving')
    capture.stop()
  }
  function dismiss() {
    clear()
    sheet.close()
  }
  $('sourceBrowse').onclick=()=>{dismiss();native()}
  $('recordStart').onclick=record
  $('recordAgain').onclick=record
  $('recordStop').onclick=finish
  $('recordUse').onclick=()=>{
    const file=clip
    dismiss()
    if(file)choose(file)
  }
  $('sourceCancel').onclick=$('sourceClose').onclick=dismiss
  sheet.oncancel=e=>{e.preventDefault();dismiss()}
  sheet.onclose=()=>{if(!sheet.open)clear()}
  window.addEventListener('pagehide',()=>{if(sheet.open)dismiss()})
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden || !sheet.open)return
    if(sheet.dataset.step==='waiting')dismiss()
    else finish()
  })
  return ()=>{
    if(sheet.open)return
    view('choose')
    sheet.showModal()
  }
}

return {fileSource}
})()
// app.js
const module0=(()=>{
const {prepare,parse,T,LIMIT}=module1
const {Receiver,transmit,estimate,packetBlocks}=module3
const {profiles,band,baud,rawRate}=module4
const {SoundPort,audioError,delay}=module6
const {showPreview,clearPreview}=module7
const {$,Display,icons,size,duration}=module8
const {fileSource}=module9
const {settings,actualSettings,configure,deviceList}=module12

icons()
const display=new Display()
let tx=true, file=null, job=null, stats={}
const set=(id,value)=>{$(id).textContent=value}
const show=(id,visible)=>{$(id).hidden=!visible}
function hint(s){$('hint').lastElementChild.textContent=s}
function notify(s='') {set('notice',s);show('notice',!!s)}
function state(s,active=false){set('state',s);$('state').classList.toggle('live',active)}
function busy(active) {
  for (const id of ['send','receive','mode','link','drop','input','reply','audioSettings','protocolSettings','tone']) $(id).disabled=active
  show('locked',active)
  show('start',!active)
  show('pause',active && tx && !job?.test)
  show('stop',active)
}
function metrics() {
  const {total=0,bytes=0,retries=0,missing=0,confirmed,pass=1,passes=1}=stats
  const ratio=total?(bytes/total+pass-1)/passes:confirmed||stats.sentEmpty?1:0
  $('progress').value=ratio
  set('percent',Math.min(100,Math.floor(ratio*100))+'%')
  set('amount',size(bytes)+' / '+size(total))
  set('retries',tx?retries+' 回':missing+' 件')
  const elapsed=stats.start?((stats.end||performance.now())-stats.start-(stats.paused||0))/1000:0
  const sent=(pass-1)*total+bytes
  const speed=elapsed>0?sent/elapsed:0
  const eta=ratio>=1?0:speed?(passes*total-sent)/speed:stats.estimate
  set('speed',speed?size(speed)+'/s':'—')
  set('eta',eta===undefined?'—':duration(eta))
  const p=stats.p
  const rows={
    '変調方式':p?'OFDM / '+(p.q?'DQPSK':'DBPSK'):'自動認識',
    'データ帯域':p?band(p).join(' – ')+' Hz':'—',
    '理論速度':p?rawRate(p)+' bit/s':'—',
    'シンボル / 符号率':p?baud(p)+' Bd / '+(p.fast?'2/3':'1/2'):'—',
    '同期相関':stats.sync!=null?Math.round(100*stats.sync)+'%':'—',
    '受信品質':stats.snr!=null?(stats.snr>=16?'良好':stats.snr>=8?'普通':'低下'):'—',
    '訂正ビット推定':(stats.corrected||0)+' bit',
    'CRC 不一致':(stats.bad||0)+' 件',
    '音声設定':stats.actual||'開始後に測定'
  }
  if (tx && stats.rounds) rows['欠損のあった送信区間']=stats.loss+' / '+stats.rounds
  if (stats.gzip) rows['圧縮前']=size(stats.original)
  const nodes=[]
  for (const [label,value] of Object.entries(rows)) {
    const k=document.createElement('dt'),v=document.createElement('dd')
    k.textContent=label;v.textContent=value;nodes.push(k,v)
  }
  $('details').replaceChildren(...nodes)
}
function selection() {
  if (job || !tx) return
  const s=settings()
  stats={total:file?.size||0,p:s.p}
  if(file) {
    set('pick',file.name)
    set('dropText',size(file.size)+' · '+(file.type||'バイナリ'))
    set('fileInfo','タップしてファイルを変更')
    set('status','送信準備完了')
    try {
      stats.estimate=estimate(file.size,s.p,s.duplex,s.repeats)
      hint('送信目安 '+duration(stats.estimate)+'（圧縮・再送前）。通信音が鳴ります。')
    } catch(e) {hint(e.message)}
  } else {
    set('status','ファイル未選択')
    hint(s.duplex?'通信音が鳴ります。音量は小さめから調整してください。':'一方向では受信の成否を確認できません。')
  }
  metrics()
}
function choose(f) {
  if (!f || job || !tx) return
  if (f.size>LIMIT) {notify('32 MiB を超えています。ファイルを分割してください。');return}
  file=f; notify();selection()
}
function switchView(sending) {
  if(job)return
  tx=sending
  notify();state('待機中');display.reset();display.draw()
  $('send').setAttribute('aria-pressed',String(tx))
  $('receive').setAttribute('aria-pressed',String(!tx))
  show('drop',tx);show('listen',!tx);show('txFields',tx);show('rxFields',!tx)
  set('heading',tx?'ファイルを送信':'ファイルを受信')
  set('instruction',tx?'相手の端末で「受信を開始」を押してから、送信を始めてください。':'先に受信を開始し、相手の端末からファイルを送信してください。')
  $('start').firstElementChild.dataset.icon=tx?'plane':'mic'
  $('start').lastElementChild.textContent=tx?'送信を開始':'受信を開始'
  icons();set('retryLabel',tx?'再送回数':'欠損ブロック')
  show('result',!tx && $('save').hasAttribute('href'))
  if(tx) selection()
  else {
    stats={}
    set('rxName','受信準備');set('rxInfo','マイクを相手のスピーカーに向けてください。')
    set('rxDetail','通信モードは自動で認識します');set('status','受信待機')
    hint('マイクの使用を許可してください。双方向では応答音が鳴ります。')
    metrics()
  }
}
function finish(j,message,signal='待機中') {
  if (j!==job)return
  job=null
  j.port.close()
  clearTimeout(j.shutdown)
  clearInterval(j.timer)
  j.resume?.()
  j.wake?.release().catch(()=>{})
  if (stats.start) stats.end=performance.now()
  show('resumeAudio',false)
  display.connect(null);busy(false);state(signal)
  set('status',message);metrics()
}
function fail(j,e) {
  if (j!==job)return
  finish(j,'停止しました','停止')
  notify(audioError(e))
}
function scheduleStop(j) {
  clearTimeout(j.shutdown)
  j.shutdown=setTimeout(()=>finish(j,'検証済み','受信完了'),21000)
}
async function incoming(j,m) {
  if(job!==j)return
  const f=parse(m.bytes)
  if(!f || (j.rx.id && f.id!==j.rx.id))return
  const reply=await j.rx.accept(m.bytes,m)
  if(job!==j || !j.rx.id)return
  const {meta,verified,received,missing}=j.rx
  if (!stats.start) {
    stats.start=performance.now()
    stats.total=meta.length; stats.original=meta.size; stats.gzip=meta.gzip
    set('rxName',meta.name);set('rxInfo',size(meta.size)+' · '+meta.mime)
    set('rxDetail',meta.duplex?'双方向転送':'一方向転送')
    if (meta.duplex && !j.s.reply) notify('送信側は双方向です。応答を「自動で応答」にして両端末で再開してください。')
  }
  if(f.type===T.DATA)stats.p=m.p
  stats.bytes=received; stats.missing=missing
  if(!verified){set('status','受信中');state('同期中',true)}
  if (verified && !stats.confirmed) {
    stats.confirmed=true;stats.end=performance.now()
    set('rxDetail','SHA-256 一致');set('status','検証済み');state('受信完了',true)
    hint('下の「保存」からファイルを保存できます。')
    showPreview(meta,verified).catch(()=>set('preview','保存して開いてください。'))
    if (meta.duplex && j.s.reply) scheduleStop(j)
    else {finish(j,'検証済み','受信完了');return}
  }
  metrics()
  if(reply && j.s.reply) {
    state('応答中',true)
    await delay(210)
    if(job!==j)return
    await j.port.play(reply,profiles.robust)
    if(job!==j)return
    state(verified?'受信完了':'同期中',true)
    if(verified) {scheduleStop(j);set('status','検証済み・再応答待ち')}
  }
}
function receivedFrame(j,m) {
  if (job!==j || j.test)return
  if (!m.valid) {stats.bad=(stats.bad||0)+1;metrics();return}
  const f=parse(m.bytes)
  if(tx ? f.id!==j.id || ![T.ACK,T.NACK,T.COMPLETE].includes(f.type) :
    (j.rx.id && f.id!==j.rx.id) || [T.ACK,T.NACK,T.COMPLETE].includes(f.type))return
  stats.snr=m.snr;stats.sync=m.sync
  stats.corrected=(stats.corrected||0)+m.corrected
  $('snr').textContent='SNR '+m.snr.toFixed(1)+' dB'
  display.points=m.points
  if(!tx) j.queue=j.queue.then(()=>incoming(j,m)).catch(e=>fail(j,e))
  else metrics()
}
async function open(j) {
  await j.port.open(!j.test && (!tx || j.s.duplex))
  if(job!==j)return
  stats.actual=actualSettings(j.port)
  set('actual',stats.actual)
  deviceList().catch(()=>{})
  display.connect(j.port.monitor)
  j.timer=setInterval(()=>{
    if (j.resume)return
    const now=performance.now(),amount=(stats.bytes||0)+((stats.pass||1)-1)*(stats.total||0)
    display.history.push(Math.max(0,amount-(j.last||0))*1000/(now-(j.at||now-1000)))
    j.last=amount; j.at=now
    if(display.history.length>60)display.history.shift()
    metrics()
  },1000)
  if(!j.test && navigator.wakeLock) navigator.wakeLock.request('screen').then(lock=>{
    if (job===j) j.wake=lock
    else lock.release()
  }).catch(()=>{})
}
async function begin(test=false) {
  if(job)return
  if(!test && tx && !file) {openSource();return}
  notify()
  const j=job={s:settings(),rx:new Receiver(),test,queue:Promise.resolve()}
  j.port=new SoundPort(j.s,m=>receivedFrame(j,m),e=>fail(j,e),s=>{if(j===job)show('resumeAudio',s!=='running')})
  busy(true);display.reset();set('pause','一時停止');state('初期化中')
  set('status',test?'テスト音':'準備中')
  try {
    if(!test) {
      stats=tx?{p:j.s.p,total:file.size}:{}
      if(tx)packetBlocks(j.s.p)
      else {clearPreview();set('rxName','受信準備');set('rxInfo','マイクを準備しています');set('rxDetail','')}
      metrics()
    }
    await open(j)
    if(job!==j)return
    if(test) {
      state('テスト音',true)
      await j.port.test()
      finish(j,'テスト終了')
      return
    }
    if(!tx) {
      if (j.rx.id) return
      state('信号を探索中',true);set('status','信号待ち')
      set('rxName','受信待機中');set('rxInfo','相手の端末で送信を開始してください。')
      set('rxDetail',j.port.pipeline+' · '+j.port.ctx.sampleRate+' Hz')
      return
    }
    const prepared=await prepare(file,j.s)
    if(job!==j)return
    j.id=prepared.id
    const {meta}=prepared
    Object.assign(stats,{total:meta.length,original:meta.size,gzip:meta.gzip,start:performance.now(),
      passes:j.s.duplex?1:j.s.repeats,estimate:estimate(meta.length,j.s.p,j.s.duplex,j.s.repeats)})
    hint(meta.gzip?'圧縮後 '+size(meta.length)+' を転送します。':'通信中は画面を開いたままにしてください。')
    const result=await transmit(prepared,{
      async checkpoint(){
        j.port.check()
        if (j.pause) {
          state('一時停止');set('status','一時停止中')
          const now=performance.now()
          await new Promise(r=>j.resume=r)
          j.resume=null
          j.port.check()
          stats.paused=(stats.paused||0)+performance.now()-now
        }
      },
      async play(packet,p,type) {
        state('送信中',true)
        set('status',type===T.START?'開始通知':type===T.CONTROL?'確認要求':j.s.duplex?'送信中':stats.pass+' / '+j.s.repeats+' 回目')
        await j.port.play(packet,p)
      },
      async wait(fn,ms) {
        state('応答待ち',true);set('status','応答待ち')
        const result=await j.port.wait(fn,ms)
        if(result)await delay(110)
        return result
      },
      progress(x){if(job===j){Object.assign(stats,x);metrics()}}
    },j.s)
    if(job!==j)return
    Object.assign(stats,result)
    if(!meta.length)stats.sentEmpty=true
    hint(result.confirmed?'相手の端末で SHA-256 の一致を確認しました。':'一方向の送信が終了しました。受信側で結果を確認してください。')
    finish(j,result.confirmed?'受信確認済み':'送信終了・応答なし','送信終了')
  } catch(e){fail(j,e)}
}
$('send').onclick=()=>switchView(true)
$('receive').onclick=()=>switchView(false)
const openSource=fileSource(choose)
$('drop').onclick=openSource
$('file').onchange=()=>{choose($('file').files[0]);$('file').value=''}
$('drop').ondragover=e=>{e.preventDefault();$('drop').classList.add('over')}
$('drop').ondragleave=()=>$('drop').classList.remove('over')
$('drop').ondrop=e=>{e.preventDefault();$('drop').classList.remove('over');choose(e.dataTransfer.files[0])}
$('start').onclick=()=>begin()
$('pause').onclick=()=>{
  if(!job)return
  job.pause=!job.pause
  set('pause',job.pause?'再開':'一時停止')
  if(!job.pause)job.resume?.()
  else set('status','フレーム後に停止')
}
$('stop').onclick=()=>{if(job)finish(job,stats.confirmed?'検証済み':'停止しました')}
$('resumeAudio').onclick=()=>job?.port.ctx.resume().catch(e=>notify(audioError(e)))
for(const id of ['tone','soundCheck']) $(id).onclick=()=>{$(id).closest('dialog').close();begin(true)}
configure(selection,v=>{if(job?.port.output)job.port.output.gain.value=v},e=>notify(audioError(e)))
window.addEventListener('pagehide',()=>{if(job)finish(job,'停止しました');clearPreview()})
switchView(true)

if (globalThis.sonoraEmbedded) {
  set('offline','単体版');$('offline').classList.add('ready')
} else if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'}).then(async reg=>{
    await navigator.serviceWorker.ready
    set('offline','オフライン対応');$('offline').classList.add('ready')
    if (reg.waiting) set('offline','全タブを閉じて更新')
  }).catch(()=>set('offline','未キャッシュ'))
} else set('offline','未キャッシュ')

return {}
})()
})()