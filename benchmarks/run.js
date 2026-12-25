import {writeFileSync} from 'node:fs'
import {cpus} from 'node:os'
import {modulate,Demodulator,profiles,rawRate,RATE} from '../src/modem/ofdm.js'
import {prepare,parse,frame,T} from '../src/protocol/frame.js'
import {shuffle,encode} from '../src/protocol/coding.js'
import {fskTx,fskRx} from './fsk.js'
import {channels,through,random} from './channel.js'
import {loopback} from './link.js'

const trials=8, packetBytes=128, fileTrials=3, fileBytes=3072
const modes={FSK:null,...profiles}
const round=(x,n=2)=>Number(x.toFixed(n))
const payload=(n,seed)=>{const r=random(seed);return Uint8Array.from({length:n},()=>Math.floor(r()*256))}
const bits=Uint8Array.from({length:256},(_,i)=>i.toString(2).split('1').length-1)
const input=(i)=>frame(T.DATA,242424,i,payload(packetBytes,100+i))
const packet=[],files=[]
for(const [mode,p] of Object.entries(modes)) {
  console.log('Evaluating',mode)
  const fixtures=Array.from({length:trials},(_,i)=>{
    const data=input(i), pcm=p?modulate(data,p):fskTx(data)
    return {data,pcm,code:shuffle(encode(data,p?.fast))}
  })
  for(const [channel,config] of Object.entries(channels)) {
    let decoded=0,raw=0,rawCount=0,after=0,fail=0,corrected=0,wall=0,air=0,cpu=0
    for(let i=0;i<trials;i++) {
      const {data,pcm,code}=fixtures[i]
      const y=through(pcm,config,831+i)
      const u=process.cpuUsage(),time=performance.now()
      let f
      if(!p)f=fskRx(y,data.length)
      else new Demodulator(r=>f=r).push(y)
      wall+=performance.now()-time
      const cpuTime=process.cpuUsage(u)
      cpu+=(cpuTime.user+cpuTime.system)/1e6
      air+=pcm.length/RATE
      if(!f || f.bytes.length!==data.length){fail++;continue}
      decoded++
      let errors=0
      for(let k=0;k<data.length;k++)errors+=bits[data[k]^f.bytes[k]]
      after+=errors
      let flipped=0
      for(let k=0;k<code.length;k++)flipped+=+(f.soft[k]<0)!==code[k]
      raw+=flipped;rawCount+=code.length
      if (!parse(f.bytes)||errors)fail++
      else corrected+=flipped
    }
    packet.push({mode,channel,rawBps:p?rawRate(p):500,success:trials-fail,trials,
      preBER:rawCount?round(raw/rawCount,7):null,postBER:decoded?round(after/(decoded*input(0).length*8),7):null,
      per:fail/trials,recovered:raw?round(corrected/raw,5):null,missedSync:trials-decoded,
      goodBps:round((trials-fail)*packetBytes*8/air),decodeMs:round(wall/trials),cpuPctRealtime:round(100*cpu/air)})
  }
}
for(const [key,config] of Object.entries({clean:{},room:channels.room,loss:channels.room,severe:channels.severe})) {
  for(const mode of ['robust','normal','rapid','turbo','auto',...(key==='clean'?['single']:[])]) {
    let count=0,seconds=0,latency=0,cost=0,retry=0,lost=0
    for(let i=0;i<fileTrials;i++) {
      const file=await prepare(new File([payload(fileBytes,200+i)],'test.bin'))
      file.id=0x52148902+i
      let dropped=false
      const x=await loopback(file,{config,seed:672+i*59,
        mode:mode==='single'?'custom':mode,custom:{...profiles.normal,blocks:1},
        lose:(t,seq)=>key==='loss'&&!dropped&&t===T.DATA&&seq>=6&&(dropped=true)})
      if(x.result?.confirmed && x.receiver.verified?.every((b,j)=>b===file.data[j]))count++
      seconds+=x.elapsed;latency+=x.first;cost+=x.decoded;lost+=x.lost
      retry+=x.result?.retries||0
    }
    files.push({mode,channel:key,success:count,trials:fileTrials,bytesPerSec:round(fileBytes*count/seconds),
      goodBps:round(fileBytes*8*count/seconds),elapsed:round(seconds/fileTrials),firstData:round(latency/fileTrials),
      retries:retry,lost,decoding:round(cost/fileTrials)})
    console.log(key,mode,count+'/'+fileTrials,files.at(-1).bytesPerSec,'B/s')
  }
}
const report={node:process.version,cpu:cpus()[0].model,platform:process.platform,peakRssMiB:round(process.resourceUsage().maxRSS/1024),
  packetBytes,fileBytes,packet,files}
writeFileSync('docs/measurements.json',JSON.stringify(report,null,2)+'\n')
const pct=x=>x===null?'—':round(x*100,3)
const tables=[
  '## パケット別の全測定値','',
  '|方式|条件|raw bit/s|受理 bit/s|BER 前 %|BER 後 %|PER %|訂正回収 %|同期失敗|復調 ms|CPU %|',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...packet.map(r=>'|'+[r.mode,r.channel,r.rawBps,r.goodBps,pct(r.preBER),pct(r.postBER),pct(r.per),pct(r.recovered),r.missedSync,r.decodeMs,r.cpuPctRealtime].join('|')+'|'),
  '','## 双方向ファイル試験の全測定値','',
  '|方式|条件|成功件数|B/s|bit/s|平均秒|初回DATA 秒|再送計|損失計|復調 ms/件|',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ...files.map(r=>'|'+[r.mode,r.channel,r.success+'/'+r.trials,r.bytesPerSec,r.goodBps,r.elapsed,r.firstData,r.retries,r.lost,r.decoding].join('|')+'|'),
  '',[report.platform,report.cpu,report.node,'全工程のピーク RSS '+report.peakRssMiB+' MiB'].join(' / '),''
]
writeFileSync('docs/tables.md',tables.join('\n'))
