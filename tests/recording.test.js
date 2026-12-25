import {pcm16,wavHeader} from '../src/audio/wav.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {Recording,recordingFile,recorderFor} from '../src/audio/recording.js'
import {LIMIT,prepare} from '../src/protocol/frame.js'
import {detect} from '../src/preview/preview.js'
import {loopback} from '../benchmarks/link.js'

const mp4='audio/mp4; codecs=mp4a.40.2'
const stamp=new Date(2026,11,25,2,3,4)
class Encoder {
  static isTypeSupported(type) {return type==='audio/mp4'}
  constructor(stream,options) {this.mimeType=options?.mimeType;this.state='inactive'}
  start() {this.state='recording'}
  append(bytes) {this.ondataavailable({data:new Blob([bytes],{type:mp4})})}
  stop() {
    this.state='inactive'
    queueMicrotask(()=>{this.append('tail');this.onstop()})
  }
}
function capture(t,get,Recorder=Encoder) {
  const track={stop(){this.ended=true}}
  const stream={getTracks:()=>[track],getAudioTracks:()=>[track]}
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{
    mediaDevices:{getUserMedia:get || (async()=>stream)}
  }})
  globalThis.MediaRecorder=Recorder
  t.after(()=>{delete globalThis.MediaRecorder;delete globalThis.navigator})
  const result={track,stream}
  result.session=new Recording({
    started:()=>result.started=true,done:f=>result.file=f,failed:e=>result.error=e
  })
  return result
}
test('M4A with codecs, WebM and Ogg retain byte content and use audio previews',async()=>{
  const f=recordingFile([new Blob(['1234ftypisom'],{type:mp4})],'',stamp)
  assert.equal(f.name,'録音-20261225-020304.m4a')
  assert.equal(f.type,'audio/mp4')
  assert.equal(detect(new Uint8Array(await f.arrayBuffer()),f.name,f.type),f.type)
  const ebml=Uint8Array.of(26,69,223,163)
  const w=recordingFile([new Blob([ebml])],'audio/webm;codecs=opus')
  assert.match(w.name,/\.webm$/)
  assert.equal(detect(ebml,w.name,w.type),'audio/webm')
  assert.equal(detect(ebml,'test.webm','video/webm'),'video/webm')
  assert.equal(detect(ebml,'test.html',w.type),'text/plain')
  assert.equal(detect(Uint8Array.of(0),'invalid.m4a',f.type),'')
  assert.match(recordingFile(['OggS'],'audio/ogg').name,/\.ogg$/)
  assert.throws(()=>recordingFile([],mp4),/記録できません/)
  assert.throws(()=>recordingFile(['test'],'text/html'),/形式/)
})
test('choose MP4 preferentially and fall back when an encoder rejects options',()=>{
  class Alternate extends Encoder {
    static isTypeSupported() {return true}
    constructor(stream,options) {
      if(options?.mimeType==='audio/mp4')throw new DOMException('','NotSupportedError')
      super(stream,options)
    }
  }
  assert.equal(recorderFor(null,Encoder).mimeType,'audio/mp4')
  assert.match(recorderFor(null,Alternate).mimeType,/^audio\/webm/)
  assert.ok(recorderFor(null,class extends Encoder {static isTypeSupported(){return false}}) instanceof Encoder)
})
test('stop releases the mic and includes the async final chunk in a verified acoustic transfer',async t=>{
  const r=capture(t)
  await r.session.start()
  assert.ok(r.started)
  r.session.recorder.append('1234ftypisom')
  r.session.recorder.append('')
  r.session.recorder.append('sound')
  r.session.stop();r.session.stop()
  assert.ok(r.track.ended)
  await Promise.resolve()
  assert.equal(await r.file.text(),'1234ftypisomsoundtail')
  const {receiver,result}=await loopback(await prepare(r.file))
  assert.ok(result.confirmed)
  assert.equal(receiver.meta.mime,r.file.type)
  assert.equal(receiver.meta.name,r.file.name)
  assert.deepEqual(receiver.verified,new Uint8Array(await r.file.arrayBuffer()))
})
test('permission granted after cancellation immediately releases microphone',async t=>{
  let grant
  const r=capture(t,()=>new Promise(resolve=>{grant=resolve}))
  const pending=r.session.start()
  r.session.close()
  grant(r.stream)
  await pending
  assert.ok(r.track.ended && !r.started && !r.file && !r.error)
})
test('cancel discards the late final event during stop',async t=>{
  const r=capture(t)
  await r.session.start()
  r.session.stop()
  r.session.close()
  await Promise.resolve()
  assert.ok(r.track.ended && !r.file && !r.error)
})
test('microphone denial and encoder startup failure return an error',async t=>{
  const denied=capture(t,async()=>{throw new DOMException('','NotAllowedError')})
  await denied.session.start()
  assert.equal(denied.error.name,'NotAllowedError')
  const busy=capture(t,undefined,class extends Encoder {start(){throw Error('busy')}})
  await busy.session.start()
  assert.equal(busy.error.message,'busy')
  assert.ok(busy.track.ended)
})
test('recording size limit aborts and discards trailing data',async t=>{
  const r=capture(t)
  await r.session.start()
  r.session.recorder.ondataavailable({data:{size:LIMIT+1}})
  await Promise.resolve()
  assert.match(r.error.message,/32 MiB/)
  assert.ok(r.track.ended && !r.file)
})

test('WAV fallback writes little-endian mono voice with bounded PCM and true length',async()=>{
  const samples=pcm16([-1.5,-0.5,0,0.5,1.5])
  const f=recordingFile([wavHeader(samples.byteLength),samples],'audio/wav')
  const bytes=await f.arrayBuffer(), v=new DataView(bytes)
  assert.equal(detect(new Uint8Array(bytes),f.name,f.type),'audio/wav')
  assert.equal(v.getUint32(4,true),f.size-8)
  assert.equal(v.getUint16(22,true),1)
  assert.equal(v.getUint32(24,true),8000)
  assert.equal(v.getUint16(34,true),16)
  assert.equal(v.getUint32(40,true),10)
  assert.deepEqual(Array.from({length:5},(_,i)=>v.getInt16(44+2*i,true)),[-32768,-16384,0,16384,32767])
})
