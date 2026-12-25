import test from 'node:test'
import assert from 'node:assert/strict'
import {fft} from '../src/modem/fft.js'
import {crc16,crc32,encode,shuffle,viterbi} from '../src/protocol/coding.js'
import {modulate,profiles,Demodulator,Resampler,samplesFor,validProfile} from '../src/modem/ofdm.js'
import {channels,through} from '../benchmarks/channel.js'
import {fskTx,fskRx} from '../benchmarks/fsk.js'
const bytes=Uint8Array.from({length:256},(_,i)=>i)
test('CRC check values, whitening and trellis correction',()=>{
  const v=new TextEncoder().encode('123456789')
  assert.equal(crc16(v),0x29b1)
  assert.equal(crc32(v),0xcbf43926)
  for (const rate of [true,false]) {
    const soft=Float32Array.from(shuffle(encode(bytes,rate)),x=>1-2*x)
    for(let i=20;i<50;i++) soft[i]*=-1
    const result=viterbi(shuffle(soft,true),bytes.length,rate)
    assert.deepEqual(result.bytes,bytes)
    assert.equal(result.corrected,30)
  }
})
test('FFT sinusoid bin and inverse',()=>{
  const re=Float64Array.from({length:512},(_,i)=>Math.cos(i*2*Math.PI*17/512))
  const x=re.slice(), im=new Float64Array(512)
  fft(re,im)
  assert.ok(Math.abs(re[17]-256)<1e-8)
  fft(re,im,true)
  assert.ok(re.every((v,i)=>Math.abs(v-x[i])<1e-10))
})
test('reference FSK',()=>assert.deepEqual(fskRx(through(fskTx(bytes),channels.noise),256).bytes,bytes))
for (const [name,p] of Object.entries(profiles)) test(name+' streamed 00..ff with noise, reflections and clock drift',()=>{
  const x=modulate(bytes,p)
  assert.equal(x.length,samplesFor(256,p))
  assert.ok(x.every(v=>Math.abs(v)<=0.861))
  const cases=['clean','impulse','multipath','clock','clip']
  if (!p.fast) cases.push('noise','room')
  for(const type of cases) {
    const y=through(x,channels[type],45), results=[]
    const d=new Demodulator(f=>results.push(f))
    for (let i=0;i<y.length;i+=311) d.push(y.subarray(i,i+311))
    assert.equal(results.length,1,type)
    assert.deepEqual(results[0].bytes,bytes,type)
  }
})
test('bad header followed by a valid packet, no pre-alignment',()=>{
  const x=modulate(bytes)
  const y=new Float32Array(4*x.length)
  y.set(x,720); y.fill(0,720+1200,720+3400); y.set(x,2*x.length+9)
  const frames=[]
  const d=new Demodulator(f=>frames.push(f))
  d.push(y)
  assert.ok(d.badHeaders>0)
  assert.equal(frames.length,1)
  assert.deepEqual(frames[0].bytes,bytes)
  assert.equal(validProfile({...profiles.rapid,low:109}),false)
})
test('resampler maintains fractional timing over callbacks',()=>{
  const x=Float32Array.from({length:85000},(_,i)=>Math.sin(i/14))
  for(const rate of [16000,44100,48000,96000]){
    const r=new Resampler(rate), a=new Resampler(rate).feed(x)
    let k=0
    for(let j=0;j<x.length;j+=128){
      for(const sample of r.feed(x.subarray(j,j+128))) assert.ok(Math.abs(sample-a[k++])<1e-5)
    }
    assert.ok(Math.abs(k-a.length)<=1)
  }
})
