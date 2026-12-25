import {canRecordWav} from '../audio/wav.js'
import {Recording} from '../audio/recording.js'
import {audioError} from '../audio/port.js'
import {$,size,duration} from './display.js'
import {settings} from './settings.js'
import {estimate} from '../protocol/transfer.js'

// A web page cannot add individual commands to the system's iOS picker.
// Keep native selection on its own user gesture, including on Safari.
export function fileSource(choose) {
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
