import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// Test-only acoustic path between two isolated pages. Forward just the PCM
// of each AudioBufferSourceNode to a gain node in the other Web Audio graph.
// Playwright does not exchange protocol bytes or provide delivery feedback.
export async function duplex(context,base,monitor) {
  const pages=await Promise.all([context.newPage(),context.newPage()])
  const [sender,receiver]=pages
  let sent=0,answers=0
  try {
    for (const [index,page] of pages.entries()) {
      monitor(page)
      await page.exposeFunction('emitSound',async(samples,rate)=>{
        if(index===0 && ++sent===3)return // START, CONTROL, first DATA (lost)
        if(index===1)answers++
        await pages[1-index].evaluate(([data,hz])=>window.receiveSound(data,hz),[samples,rate])
      })
      await page.addInitScript(()=>{
        const start=AudioBufferSourceNode.prototype.start
        AudioContext.prototype.createMediaStreamSource=function(){
          const mic=this.createGain()
          let next=0
          window.receiveSound=(values,rate)=>{
            const buffer=this.createBuffer(1,values.length,rate)
            buffer.copyToChannel(Float32Array.from(values),0)
            const node=this.createBufferSource()
            node.buffer=buffer
            node.connect(mic)
            next=Math.max(next,this.currentTime+0.025)
            start.call(node,next)
            next+=buffer.duration
          }
          return mic
        }
        AudioBufferSourceNode.prototype.start=function(...args) {
          const result=start.apply(this,args)
          window.emitSound(Array.from(this.buffer.getChannelData(0)),this.buffer.sampleRate)
          return result
        }
      })
      await page.goto(base)
    }
    await receiver.click('#receive')
    await receiver.click('#start')
    await receiver.waitForFunction(()=>document.querySelector('#status').textContent==='信号待ち')
    const original=Buffer.from(Array.from({length:590},(_,i)=>i&255))
    await sender.setInputFiles('#file',{name:'loop.bin',mimeType:'application/octet-stream',buffer:original})
    await sender.selectOption('#mode','normal')
    await sender.click('#start')
    await sender.waitForFunction(()=>document.querySelector('#status').textContent==='受信確認済み',null,{timeout:38000})
    assert.ok(answers>=3 && sent>=7)
    assert.match(await sender.textContent('#retries'),/^[1-9]/)
    const [download]=await Promise.all([receiver.waitForEvent('download'),receiver.click('#save')])
    assert.deepEqual(readFileSync(await download.path()),original)
    await receiver.click('#stop')
    console.log('PASS half duplex across two tabs, dropped DATA, replies, selective retry and verified bytes',sent,answers)
  } catch(e) {
    for(const p of pages)console.log((await p.locator('body').innerText()).slice(0,900))
    throw e
  } finally {
    for(const p of pages)await p.close()
  }
}
