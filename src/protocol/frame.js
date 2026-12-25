import {crc32} from './coding.js'

export const T = Object.freeze({START:1,METADATA:2,DATA:3,ACK:4,NACK:5,COMPLETE:6,CONTROL:7})
export const BLOCK=128
export const LIMIT=32*1024*1024
export const viewOf = b => new DataView(b.buffer,b.byteOffset,b.byteLength)
export const equal = (a,b) => a.length===b.length && a.every((v,i)=>v===b[i])
export const hex = b => Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
export const digest = async b => new Uint8Array(await crypto.subtle.digest('SHA-256',b))

export function frame(type,id,seq,body=new Uint8Array()) {
  if (!Number.isInteger(seq) || seq<0 || seq>0xffffffff || !id || type<1 || type>7 ||
    !(body instanceof Uint8Array) || body.length>1024) throw Error('Invalid frame')
  const packet=new Uint8Array(16+body.length), v=viewOf(packet)
  packet[0]=1; packet[1]=type
  v.setUint32(2,id); v.setUint32(6,seq); v.setUint16(10,body.length)
  packet.set(body,12)
  v.setUint32(packet.length-4,crc32(packet.subarray(0,-4)))
  return packet
}

export function parse(packet) {
  if (!(packet instanceof Uint8Array) || packet.length<16 || packet.length>1040 ||
    packet[0]!==1 || packet[1]<1 || packet[1]>7) return null
  const v=viewOf(packet), id=v.getUint32(2)
  if (!id || v.getUint16(10)!==packet.length-16 ||
    v.getUint32(packet.length-4)!==crc32(packet.subarray(0,-4))) return null
  return {type:packet[1],id,seq:v.getUint32(6),body:packet.subarray(12,-4)}
}

export function safeName(name) {
  const s=name.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\\/:*?"<>|]/g,'_')
    .trim().replace(/^\.+|[. ]+$/g,'')
  return s || 'received.bin'
}
function metadata(file,hash,size,gzip,duplex) {
  const utf=new TextEncoder(), name=utf.encode(safeName(file.name)), mime=utf.encode(file.type||'application/octet-stream')
  if (name.length>767 || mime.length>180) throw Error('ファイル名または形式名が長すぎます。短くしてください。')
  const bytes=new Uint8Array(44+name.length+mime.length), v=viewOf(bytes)
  bytes[0]=+duplex | (+gzip<<1)
  v.setUint32(1,file.size); v.setUint32(5,size); bytes.set(hash,9)
  v.setUint16(41,name.length); bytes[43]=mime.length
  bytes.set(name,44); bytes.set(mime,44+name.length)
  return bytes
}
export function readMeta(b) {
  if (b.length<45 || b[0]>3) return null
  const v=viewOf(b), size=v.getUint32(1), length=v.getUint32(5), n=v.getUint16(41), m=b[43]
  const gzip=!!(b[0]&2)
  if (size>LIMIT || length>LIMIT || !n || n>767 || m>180 || 44+n+m!==b.length ||
    (gzip ? !length || length>=size : length!==size)) return null
  const utf=new TextDecoder('utf-8',{fatal:true})
  try {
    const name=safeName(utf.decode(b.subarray(44,44+n)))
    const mime=utf.decode(b.subarray(44+n))
    if (!/^[\x20-\x7e]*$/.test(mime)) return null
    return {name,mime,size,length,gzip,duplex:!!(b[0]&1),hash:b.slice(9,41),count:Math.ceil(length/BLOCK)}
  } catch {return null}
}
export async function prepare(file,{duplex=true,compress=true}={}) {
  if (file.size>LIMIT) throw Error('1 回に送れる上限は 32 MiB です。小さく分割してください。')
  let data=new Uint8Array(await file.arrayBuffer())
  const hash=await digest(data)
  const textLike=/^text\//i.test(file.type)||/\.(txt|json|xml|html?|js|csv|md|log|svg|css|yaml|py|ts)$/i.test(file.name)
  let gzip=false
  if (compress && textLike && file.size>=256 && typeof CompressionStream==='function') {
    try {
      const zipped=await new Response(file.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      if (zipped.byteLength+16<data.length) {data=new Uint8Array(zipped); gzip=true}
    } catch { /* Uncompressed transfer remains interoperable. */ }
  }
  const id=crypto.getRandomValues(new Uint32Array(1))[0] || 1
  const info=metadata(file,hash,data.length,gzip,duplex)
  const meta=readMeta(info)
  if (!meta) throw Error('ファイル情報を確認してください。')
  return {id,info,meta,data}
}
export async function restore(meta,data) {
  if (data.length!==meta.length) throw Error('受信サイズが一致しません。')
  if (meta.gzip) {
    if (typeof DecompressionStream!=='function') throw Error('送信側で圧縮をオフにして再送してください。')
    const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
    const original=new Uint8Array(meta.size)
    let at=0
    for (;;) {
      const {value,done}=await reader.read()
      if (done) break
      if (at+value.length>original.length) {await reader.cancel(); throw Error('展開サイズが上限を超えました。')}
      original.set(value,at); at+=value.length
    }
    if (at!==meta.size) throw Error('展開後のサイズが一致しません。')
    data=original
  }
  if (!equal(await digest(data),meta.hash)) throw Error('SHA-256 が一致しません。受信をやり直してください。')
  return data
}
