import {WaveCapture,wavHeader} from './wav.js'
import {LIMIT} from '../protocol/frame.js'

const types=['audio/mp4','audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/webm']
const extensions={'audio/mp4':'m4a','audio/x-m4a':'m4a','audio/webm':'webm','audio/ogg':'ogg','audio/wav':'wav','audio/aac':'aac','audio/mpeg':'mp3'}

export function recorderFor(stream,Recorder=globalThis.MediaRecorder) {
  // WebKit commonly supports AAC in MP4. Use the browser's own encoder when
  // it does not report a supported container or rejects a bitrate hint.
  for(const mimeType of types) {
    if(!Recorder.isTypeSupported?.(mimeType)) continue
    try {return new Recorder(stream,{mimeType,audioBitsPerSecond:24000})}
    catch(e) {if(e.name!=='NotSupportedError' && e.name!=='TypeError') throw e}
  }
  return new Recorder(stream)
}

export function recordingFile(parts,mime,date=new Date()) {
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
export class Recording {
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
