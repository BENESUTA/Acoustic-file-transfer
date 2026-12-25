import {T,BLOCK,viewOf,equal,frame,parse,readMeta,restore} from './frame.js'
import {control,profiles,samplesFor,RATE,validProfile} from '../modem/ofdm.js'

const names=['robust','normal','rapid','turbo']
const windows=[6,18,24,30]
const maskFor=count=>2**count-1
const clampByte=x=>Math.max(0,Math.min(255,Math.round(x)))

// Accept one session at a time. Every reply is solicited by a numbered poll.
export class Receiver {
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

export class Adaptation {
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

export function packetBlocks(p) {
  if (!validProfile(p)) throw Error('周波数帯域とシンボルレートの組み合わせを確認してください。')
  for (let k=Math.min(8,p.blocks);k>0;k--) {
    if (samplesFor(k*BLOCK+16,p)<RATE*2.5) return k
  }
  if (samplesFor(BLOCK+16,p)<RATE*6) return 1
  throw Error('帯域幅を広げてください。')
}

export function estimate(length,p,duplex=true,repeats=2) {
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
export async function transmit(file,io,{mode='auto',custom,repeats=2}={}) {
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
