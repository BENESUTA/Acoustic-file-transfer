import test from 'node:test'
import assert from 'node:assert/strict'
import {detect} from '../src/preview/preview.js'
import {frame,parse,T,prepare,readMeta,LIMIT} from '../src/protocol/frame.js'
import {modulate,Demodulator,RATE,profiles} from '../src/modem/ofdm.js'
import {packetBlocks,Receiver} from '../src/protocol/transfer.js'
import {through,channels} from '../benchmarks/channel.js'

test('active data as text and binary magic checks',()=>{
  const text=s=>new TextEncoder().encode(s)
  const png=Uint8Array.of(137,80,78,71,13,10,26,10)
  assert.equal(detect(png,'x.bin'),'image/png')
  assert.equal(detect(png,'x.html'),'text/plain')
  assert.equal(detect(text('<svg onload="throw 1"/>'),'svg.png'),'')
  assert.equal(detect(text('a=b()'),'untrusted.mjs'),'text/plain')
  assert.equal(detect(text('%PDF-1.7'),'a'),'application/pdf')
  assert.equal(detect(text('RIFF1234WAVE'),'a'),'audio/wav')
  assert.equal(detect(text('1234ftypisom'),'a'),'video/mp4')
  assert.equal(detect(text('GIF89a'),'a'),'image/gif')
  assert.equal(detect(text('ID3'),'a'),'audio/mpeg')
})
test('limit before file access and strict metadata handling',async()=>{
  await assert.rejects(prepare({size:LIMIT+1}),/32 MiB/)
  const a=await prepare(new File(['a'],'a.bin'))
  const b=a.info.slice()
  b[44]=255;assert.equal(readMeta(b),null)
  const f=frame(T.DATA,345,700,new Uint8Array(1024))
  assert.equal(parse(f).body.length,1024)
  const r=new Receiver()
  await r.accept(frame(T.START,a.id,0,a.info))
  assert.equal(await r.accept(frame(T.CONTROL,a.id,0,Uint8Array.of(31,0,1))),null)
  assert.equal(await r.accept(frame(T.CONTROL,a.id,1,Uint8Array.of(1,0,1))),null)
  assert.equal(r.received,0)
})
test('custom OFDM profile and multiple maximum-size packets in a continuous stream',()=>{
  const p={n:1024,low:90,groups:19,fast:true,q:true,long:false,blocks:8}
  assert.ok(packetBlocks(p)>=1)
  const stream=new Demodulator(result=>frames.push(result))
  const frames=[]
  const a=frame(T.DATA,19,25,new Uint8Array(1024).fill(169))
  const b=frame(T.DATA,19,33,Uint8Array.from({length:230},(_,j)=>j))
  const x=modulate(a,profiles.rapid), y=modulate(b,p)
  const seq=new Float32Array(2*RATE+x.length+y.length)
  seq.set(x,2*RATE)
  seq.set(y,2*RATE+x.length)
  stream.push(through(seq,channels.clock,731))
  assert.equal(frames.length,2)
  assert.deepEqual(frames[0].bytes,a)
  assert.deepEqual(frames[1].bytes,b)
  assert.equal(frames[1].p.n,1024)
})
