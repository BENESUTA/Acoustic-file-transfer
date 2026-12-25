import {Demodulator,Resampler,modulate} from '../modem/ofdm.js'
import {parse} from '../protocol/frame.js'
let modem,converter
self.onmessage=({data})=>{
  try {
    if (data.rate) {
      converter=new Resampler(data.rate)
      modem=new Demodulator(({bytes,corrected,coded,snr,sync,points,p})=>{
        const valid=!!parse(bytes)
        self.postMessage({bytes,corrected,coded,snr,sync,points,p,valid},[bytes.buffer])
      })
    } else if (data.samples) {
      modem.push(converter.feed(data.samples))
    } else if (data.packet) {
      const pcm=modulate(data.packet,data.p)
      self.postMessage({pcm},[pcm.buffer])
    }
  } catch (e) { self.postMessage({error:e.message}) }
}
