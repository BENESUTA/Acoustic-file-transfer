import {$} from './display.js'
import {AudioEngine} from '../audio/port.js'
import {profiles,band,RATE,rawRate} from '../modem/ofdm.js'
import {packetBlocks} from '../protocol/transfer.js'

export function settings() {
  const mode=$('mode').value, n=+$('symbol').value
  const low=Math.round(+$('low').value*n/RATE)
  const groups=Math.round(((+$('high').value)*n/RATE-low+1)/9)
  const custom={n,low,groups,q:$('mod').value==='q',long:false,fast:!!+$('fec').value,blocks:+$('blocks').value}
  const p=mode==='custom'?custom:profiles[mode==='auto'?'normal':mode]
  return {mode,p,custom,duplex:$('link').value==='two',repeats:+$('repeats').value,
    compress:$('compress').checked,reply:$('reply').value==='yes',
    volume:+$('volume').value/100,gain:+$('gain').value,mic:$('micDevice').value,sink:$('sink').value,
    channels:+$('channels').value,rate:+$('rate').value,
    echo:$('echo').checked,noise:$('noise').checked,agc:$('agc').checked}
}
export function actualSettings(port) {
  const a=port.actual, s=port.settings
  const flag=v=>v===undefined?'?':v?'オン':'オフ'
  const actual=port.ctx.sampleRate+' Hz (Web Audio)'
  if (!a) return actual+' · マイクなし'
  return actual+' · '+port.pipeline+' · マイク '+(a.sampleRate||'不明')+' Hz / '+(a.channelCount||'?')+' ch · エコー除去 '+flag(a.echoCancellation)+' / ノイズ抑制 '+flag(a.noiseSuppression)+' / 自動ゲイン '+flag(a.autoGainControl)+' · 入力 '+s.gain+' 倍'
}
export async function deviceList() {
  if (!navigator.mediaDevices?.enumerateDevices) return
  const list=await navigator.mediaDevices.enumerateDevices()
  for(const id of ['micDevice','input','sink']) {
    const el=$(id), val=el.value
    el.length=1
    const kind=id==='sink'?'audiooutput':'audioinput'
    for(const d of list) if(d.kind===kind && d.deviceId && d.deviceId!=='default') {
      el.add(new Option(d.label||'デバイス '+el.length,d.deviceId))
    }
    if([...el.options].some(o=>o.value===val)) el.value=val
  }
}
export function configure(change,volume,fail) {
  const available=navigator.mediaDevices?.getSupportedConstraints?.()||{}
  for (const [id,k] of Object.entries({echo:'echoCancellation',noise:'noiseSuppression',agc:'autoGainControl',channels:'channelCount',rate:'sampleRate'})) {
    if(!available[k]) $(id).disabled=true
  }
  if (!AudioEngine?.prototype.setSinkId) {
    $('sink').disabled=true; $('sink').options[0].text='システムで選択'
  }
  $('help').onclick=()=>$('guide').showModal()
  $('settings').onclick=()=>$('options').showModal()
  document.querySelectorAll('.close').forEach(el=>el.onclick=()=>el.closest('dialog').close())
  $('input').onchange=()=>$('micDevice').value=$('input').value
  $('micDevice').onchange=()=>$('input').value=$('micDevice').value
  $('devices').onclick=async()=>{
    let stream
    try {
      stream=await navigator.mediaDevices.getUserMedia({audio:true})
      await deviceList()
      $('actual').textContent='一覧を更新しました。転送開始後に実際の設定を表示します。'
    } catch(e){$('options').close();fail(e)}
    finally {stream?.getTracks().forEach(t=>t.stop())}
  }
  $('gain').oninput=()=>$('gainLabel').textContent=(+$('gain').value).toFixed(1)+' 倍'
  $('volume').oninput=()=>{
    $('volumeLabel').textContent=$('volume').value+'%'
    volume(+$('volume').value/100)
  }
  function customUpdate() {
    const {custom}=settings()
    try {
      const n=packetBlocks(custom)
      $('actualCustom').textContent='実際の帯域 '+band(custom).join(' ～ ')+' Hz · '+rawRate(custom)+' bit/s · 最大 '+n*128+' B'
      $('apply').disabled=false
    } catch(e){$('actualCustom').textContent=e.message;$('apply').disabled=true}
  }
  for(const id of ['low','high','center','width','symbol','mod','fec','blocks']) {
    $(id).onchange=()=>{
      if (id==='low'||id==='high') {
        $('center').value=(+$('low').value + +$('high').value)/2
        $('width').value=+$('high').value - +$('low').value
      } else if(id==='center'||id==='width') {
        $('low').value=+$('center').value-+$('width').value/2
        $('high').value=+$('center').value + +$('width').value/2
      }
      customUpdate();change()
    }
  }
  $('mode').onchange=()=>{
    if ($('mode').value==='custom') {$('customBox').open=true;$('options').showModal()}
    change()
  }
  for(const id of ['link','repeats','compress']) $(id).onchange=change
  $('apply').onclick=()=>{$('mode').value='custom';$('options').close();change()}
  customUpdate()
  deviceList().catch(()=>{})
}
