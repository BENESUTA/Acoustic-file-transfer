import {Receiver,transmit} from '../src/protocol/transfer.js'
import {parse,T} from '../src/protocol/frame.js'
import {modulate,Demodulator,control,RATE} from '../src/modem/ofdm.js'
import {through} from './channel.js'

// Both directions go through PCM and independent streaming receivers.
export async function loopback(file,{config={},seed=51,lose=()=>false,...settings}={}) {
  const receiver=new Receiver(), trace=[]
  let air=0, delay=0, decoded=0, turn=0, answer=null, first=0, lost=0
  function link(packet,p,returning) {
    const {type,seq}=parse(packet)
    trace.push({type,seq,len:packet.length-16,p})
    const pcm=modulate(packet,p)
    air+=pcm.length/RATE
    if (lose(type,seq,returning,turn++)) {lost++;return null}
    const samples=through(pcm,config,seed+turn)
    const start=performance.now()
    let frame=null
    const demod=new Demodulator(f=>{if(parse(f.bytes)) frame=f})
    for(let i=0;i<samples.length;i+=733) demod.push(samples.subarray(i,i+733))
    decoded+=performance.now()-start
    if (!frame) lost++
    return frame
  }
  const io={
    async play(packet,p,type) {
      const result=link(packet,p,false)
      if (!result) return
      if (type===T.DATA && !first) first=air+delay
      const reply=await receiver.accept(result.bytes,result)
      if (reply) {
        delay+=0.32
        answer=link(reply,control,true)?.bytes
      }
    },
    async wait(match,timeout) {
      const result=answer && match(answer)
      answer=null
      if (!result) delay+=timeout/1000
      return result
    }
  }
  let result, error
  try {result=await transmit(file,io,settings)} catch(e){error=e.message}
  return {receiver,result,error,trace,elapsed:air+delay,air,first,decoded,lost}
}
