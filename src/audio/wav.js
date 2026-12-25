import {Resampler} from '../modem/ofdm.js'
import {AudioEngine} from './port.js'

// Voice-only fallback for browsers with Web Audio but no MediaRecorder.
// Keep 16-bit PCM for player compatibility, at 8 kHz to limit transfer time.
const rate=8000
export function pcm16(samples) {
  const data=new DataView(new ArrayBuffer(samples.length*2))
  for(let i=0;i<samples.length;i++) {
    data.setInt16(2*i,Math.max(-32768,Math.min(32767,Math.round(samples[i]*32768))),true)
  }
  return data.buffer
}
export function wavHeader(length) {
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
export function canRecordWav() {
  return !!AudioEngine?.prototype.createScriptProcessor
}

export class WaveCapture {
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
