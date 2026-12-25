// Reference 4-FSK. 250 symbols/s, four orthogonal tones and noncoherent energy detection.
import {RATE,chirp,findChirp} from '../src/modem/ofdm.js'
import {encode,viterbi,shuffle,codedSize} from '../src/protocol/coding.js'
const N=RATE/250
const tones=Array.from({length:4},(_,k)=>Float32Array.from({length:N},(_,j)=>Math.sin(2*Math.PI*(6+k*3)*j/N)))
const quad=Array.from({length:4},(_,k)=>Float32Array.from({length:N},(_,j)=>Math.cos(2*Math.PI*(6+k*3)*j/N)))
export function fskTx(bytes) {
  const bits=shuffle(encode(bytes)), x=new Float32Array(240+chirp.length+192+bits.length*N/2+288)
  x.set(chirp,240)
  for (let i=0,at=1200;i<bits.length;i+=2,at+=N) {
    const tone=tones[2*bits[i]+bits[i+1]]
    for (let j=0;j<N;j++) x[at+j]=tone[j]*0.318
  }
  return x
}
export function fskRx(x,len) {
  const m=findChirp(x)
  if (!m) return null
  const soft=new Float32Array(codedSize(len,false))
  for (let i=0,at=m.at+chirp.length+192;i<soft.length;i+=2,at+=N) {
    const e=tones.map((tone,k)=>{
      let a=0,b=0
      for (let j=0;j<N;j++) {a+=tone[j]*x[at+j]; b+=quad[k][j]*x[at+j]}
      return Math.sqrt(a*a+b*b)
    })
    soft[i]=Math.max(e[0],e[1])-Math.max(e[2],e[3])
    soft[i+1]=Math.max(e[0],e[2])-Math.max(e[1],e[3])
  }
  return {...viterbi(shuffle(soft,true),len),soft}
}
