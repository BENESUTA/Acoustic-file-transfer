import {prepare,parse,T,LIMIT} from './protocol/frame.js'
import {Receiver,transmit,estimate,packetBlocks} from './protocol/transfer.js'
import {profiles,band,baud,rawRate} from './modem/ofdm.js'
import {SoundPort,audioError,delay} from './audio/port.js'
import {showPreview,clearPreview} from './preview/preview.js'
import {$,Display,icons,size,duration} from './ui/display.js'
import {fileSource} from './ui/file-source.js'
import {settings,actualSettings,configure,deviceList} from './ui/settings.js'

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
