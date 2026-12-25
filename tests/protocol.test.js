import test from 'node:test'
import assert from 'node:assert/strict'
import {T,frame,parse,prepare,restore,readMeta,safeName,hex,digest,BLOCK,LIMIT,viewOf} from '../src/protocol/frame.js'
import {Adaptation,Receiver,transmit,packetBlocks} from '../src/protocol/transfer.js'
import {profiles} from '../src/modem/ofdm.js'
import {loopback} from '../benchmarks/link.js'
import {channels} from '../benchmarks/channel.js'
const data=Uint8Array.from({length:3017},(_,i)=>i)
const sample=(options={},bytes=data)=>prepare(new File([bytes],'波形🎹.bin',{type:'application/octet-stream'}),options)
test('frame length, offsets, CRC and malformed input',()=>{
  const packet=frame(T.DATA,0x12345678,456,data.slice(0,512))
  assert.deepEqual([...packet.slice(0,12)],[1,3,18,52,86,120,0,0,1,200,2,0])
  assert.deepEqual(parse(packet).body,data.slice(0,512))
  for (let i=0;i<packet.length;i++){
    const changed=packet.slice(); changed[i]^=1
    assert.equal(parse(changed),null)
    assert.equal(parse(packet.subarray(i+1)),null)
  }
  assert.throws(()=>frame(9,0,1))
  assert.throws(()=>frame(T.DATA,1,0,data))
})
test('SHA-256, bounded metadata and gzip',async()=>{
  assert.equal(hex(await digest(new Uint8Array())),'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(safeName('../../x/\u202eabc'),'_.._x__abc')
  const {meta,info,data:z}=await prepare(new File([data],'text.txt',{type:'text/plain'}))
  assert.ok(meta.gzip)
  assert.deepEqual(await restore(meta,z),data)
  await assert.rejects(restore({...meta,size:200},z))
  const invalid=info.slice(); viewOf(invalid).setUint32(1,LIMIT+1)
  assert.equal(readMeta(invalid),null)
  for(let i=0;i<info.length;i++) assert.equal(readMeta(info.subarray(0,i)),null)
  const broken=await sample()
  broken.data[4]^=1
  await assert.rejects(restore(broken.meta,broken.data),/SHA-256/)
})
test('out-of-order, cross-session, bogus block, duplicate and zero length',async()=>{
  const r=new Receiver(), {id,info}=await sample()
  const feed=(seq,b)=>r.accept(frame(T.DATA,id,seq,b))
  await r.accept(frame(T.START,id,0,info))
  await r.accept(frame(T.DATA,id^3||2,0,data.slice(0,128)))
  await feed(0xffffffff,data.slice(0,128)); await feed(0,data.slice(0,12))
  assert.equal(r.received,0)
  await feed(23,data.slice(23*BLOCK)); await feed(23,data.slice(23*BLOCK))
  assert.equal(r.missing,23)
  for(let i=22;i>=0;i--) await feed(i,data.slice(i*BLOCK,(i+1)*BLOCK))
  assert.equal(r.missing,0)
  assert.deepEqual(r.verified,data)
  const zero=await loopback(await sample({},new Uint8Array()))
  assert.ok(zero.result.confirmed)
  assert.equal(zero.receiver.verified.length,0)
})
test('adaptive hysteresis and payload cap',()=>{
  const a=new Adaptation(), good={mask:0,snr:25,ber:0.001,sync:0.71}
  a.observe(good); assert.equal(a.level,1)
  a.observe(good); assert.equal(a.level,2)
  a.observe({...good,mask:1}); assert.equal(a.level,1)
  a.observe(good); a.observe(good); assert.equal(a.level,1)
  assert.equal(packetBlocks(profiles.rapid),6)
  assert.throws(()=>packetBlocks({...profiles.normal,low:-1}))
})
test('acoustic selective repeat, lost ACK and lost COMPLETE',async()=>{
  const dropped=new Set()
  const lose=(t,seq)=>{
    if ((t===T.DATA && seq===3) || t===T.ACK || t===T.COMPLETE) {
      if (!dropped.has(t)) {dropped.add(t);return true}
    }
  }
  const x=await loopback(await sample(),{mode:'normal',config:channels.room,lose})
  assert.ok(x.result?.confirmed,x.error)
  assert.equal(x.result.retries,3)
  assert.deepEqual(x.trace.filter(f=>f.type===T.DATA).map(f=>f.seq),[0,3,6,9,12,15,3,18,21])
  assert.deepEqual(x.receiver.verified,data)
  assert.equal(x.receiver.meta.name,'波形🎹.bin')
})
test('duplex recovery when the first START is lost',async()=>{
  const x=await loopback(await sample({},data.slice(0,63)),{lose:(t,s,r,i)=>!i})
  assert.ok(x.result?.confirmed,x.error)
})
test('one-way repeat fills holes without a reverse channel',async()=>{
  let dropped=false
  const x=await loopback(await sample({duplex:false}),{lose:t=>t===T.DATA && !dropped && (dropped=true)})
  assert.equal(x.result.confirmed,false)
  assert.deepEqual(x.receiver.verified,data)
  assert.ok(!x.trace.some(f=>f.type===T.CONTROL || f.type===T.ACK))
})
test('timeout and unrelated ACK cannot claim delivery',async()=>{
  const file=await sample()
  const bogus=frame(T.ACK,file.id,0,new Uint8Array(9))
  await assert.rejects(transmit(file,{play(){},wait(fn){return fn(bogus)}}),/応答/)
})
test('automatic rate changes across windows and robust retransmission',async()=>{
  const bytes=Uint8Array.from({length:15360},(_,i)=>(19*i+14)&255)
  const x=await loopback(await sample({},bytes))
  assert.ok(x.result.confirmed)
  assert.deepEqual(x.receiver.verified,bytes)
  const modes=new Set(x.trace.filter(f=>f.type===T.DATA).map(f=>f.p))
  assert.ok(modes.has(profiles.normal)&&modes.has(profiles.rapid)&&modes.has(profiles.turbo))
  const y=await loopback(await sample(),{config:channels.severe})
  assert.deepEqual(y.receiver.verified,data)
  assert.ok(y.trace.some(f=>f.type===T.DATA && f.p===profiles.robust))
})
test('one-way compressed UTF-8 file uses bounded decompression and original integrity',async()=>{
  const b=new TextEncoder().encode('これは受信試験です。'.repeat(1000))
  const file=await prepare(new File([b],'test.txt',{type:'text/plain'}),{duplex:false})
  assert.ok(file.meta.gzip)
  const x=await loopback(file,{mode:'robust',repeats:1})
  assert.deepEqual(x.receiver.verified,b)
})
test('a single isolated lost frame defers a downgrade until a second loss',()=>{
  const a=new Adaptation(), q={mask:7,snr:15,ber:0.01,sync:0.8}
  a.observe(q,18)
  assert.equal(a.level,1)
  a.observe(q,18)
  assert.equal(a.level,0)
})
