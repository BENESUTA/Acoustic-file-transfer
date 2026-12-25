import {hex} from '../protocol/frame.js'
import {$,size} from '../ui/display.js'

let urls=[], generation=0
function local(blob) {
  const url=URL.createObjectURL(blob)
  urls.push(url)
  return url
}
export function clearPreview() {
  generation++
  $('preview').replaceChildren()
  $('save').removeAttribute('href')
  $('result').hidden=true
  urls.forEach(url=>URL.revokeObjectURL(url))
  urls=[]
}
export function detect(bytes,name,mime='') {
  const starts=(...a)=>a.every((v,i)=>bytes[i]===v)
  const ascii=(s,i=0)=>[...s].every((v,j)=>bytes[i+j]===v.charCodeAt(0))
  if (/\.(html?|xhtml|svg|xml|[cm]?js|ts|css|py|json|csv|txt|log|md|yml|yaml|sh|php)$/i.test(name)) return 'text/plain'
  if (starts(137,80,78,71,13,10,26,10)) return 'image/png'
  if (starts(255,216,255)) return 'image/jpeg'
  if (ascii('GIF89a') || ascii('GIF87a')) return 'image/gif'
  if (ascii('RIFF') && ascii('WEBP',8)) return 'image/webp'
  if (ascii('RIFF') && ascii('WAVE',8)) return 'audio/wav'
  if (ascii('ftyp',4)) {
    if (ascii('avif',8) || ascii('avis',8)) return 'image/avif'
    return ascii('M4A ',8) || /\.m4a$/i.test(name)?'audio/mp4':'video/mp4'
  }
  if (ascii('OggS')) return 'audio/ogg'
  if (ascii('ID3') || (bytes[0]===255 && (bytes[1]&0xe0)===0xe0)) return 'audio/mpeg'
  if (starts(26,69,223,163)) return /^audio\/webm(?:;|$)/i.test(mime)?'audio/webm':'video/webm'
  if (ascii('%PDF-')) return 'application/pdf'
  return ''
}
function action(label,fn) {
  const button=document.createElement('button')
  button.className='sub'; button.textContent=label; button.onclick=fn
  $('preview').append(button)
}
export async function showPreview(meta,bytes) {
  clearPreview()
  const token=generation
  const blob=new Blob([bytes],{type:'application/octet-stream'})
  $('result').hidden=false
  $('resultName').textContent=meta.name+' · '+size(meta.size)+' · '+meta.mime
  $('hash').textContent='SHA-256 '+hex(meta.hash)
  $('save').href=local(blob); $('save').download=meta.name
  const type=detect(bytes,meta.name,meta.mime)
  const zone=$('preview')
  const fallback='この形式はプレビューできません。保存して開いてください。'
  if (type==='text/plain'||(!type && /^text\//i.test(meta.mime))) {
    const cap=128*1024
    const str=await blob.slice(0,cap).text()
    if(token!==generation)return
    const pre=document.createElement('pre')
    pre.textContent=str
    action('表示範囲をコピー',async e=>{
      const b=e.currentTarget
      try {await navigator.clipboard.writeText(str); b.textContent='コピーしました'}
      catch {b.textContent='本文を選択してコピーしてください'}
    })
    if(bytes.length>cap) zone.append('先頭 128 KiB を表示')
    zone.append(pre)
  } else if(type.startsWith('audio/')||type.startsWith('video/')||type.startsWith('image/')) {
    const image=type.startsWith('image/')
    const node=document.createElement(image?'img':type.split('/')[0])
    if (image) {
      node.alt=meta.name
      let scale=1
      const zoom=n=>{scale=Math.max(.25,Math.min(6,scale*n));node.width=Math.round(scale*Math.min(zone.clientWidth,node.naturalWidth||zone.clientWidth));node.classList.add('zoomed')}
      action('縮小',()=>zoom(0.8));action('拡大',()=>zoom(1.25))
    } else {node.controls=true;node.preload='metadata';node.playsInline=true}
    node.onerror=()=>{if(token===generation)zone.textContent=fallback}
    node.src=local(blob.slice(0,blob.size,type))
    zone.append(node)
  } else zone.textContent=type==='application/pdf'?'PDF は保存後に端末のビューアで開いてください。':fallback
}
