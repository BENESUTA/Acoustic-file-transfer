import {RATE,chirp} from '../modem/ofdm.js'
export const AudioEngine = globalThis.AudioContext || globalThis.webkitAudioContext

export function audioError(e) {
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
export const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function stopped() {return new DOMException('停止しました','AbortError')}
export class SoundPort {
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
