import assert from 'node:assert/strict'
import {prepare} from '../src/protocol/frame.js'
import {loopback} from '../benchmarks/link.js'
import {detect} from '../src/preview/preview.js'

// Keep the browser's actual MediaRecorder and playback pipeline. Inspect only
// the File presented for review, then replay it through both acoustic modems.
export async function checkRecording(page,samples) {
  console.log('Recording environment',await page.evaluate(()=>({
    secure:isSecureContext,recorder:typeof MediaRecorder,dialog:typeof HTMLDialogElement.prototype.showModal,
    mic:typeof navigator.mediaDevices?.getUserMedia,wav:typeof AudioContext.prototype.createScriptProcessor
  })))
  const original=await page.textContent('#pick')
  await page.click('#drop')
  assert.ok(await page.isVisible('#sourceBrowse'))
  assert.ok(await page.locator('#fileSource').evaluate(el=>el.scrollWidth<=el.clientWidth))
  if(!samples) {
    await page.screenshot({path:'test-results/record-choices.png'})
    await page.evaluate(()=>{
      const devices=navigator.mediaDevices
      const original=devices.getUserMedia
      devices.getUserMedia=async(...args)=>{
        devices.getUserMedia=original
        throw new DOMException('denied','NotAllowedError')
      }
    })
    await page.click('#recordStart')
    await page.waitForSelector('#recordError:visible')
    assert.match(await page.textContent('#recordError'),/許可/)
  }
  await page.evaluate(()=>{
    const create=URL.createObjectURL
    URL.createObjectURL=function(file) {
      if(file instanceof File) {
        window.testClip=file
        URL.createObjectURL=create
      }
      return create.call(this,file)
    }
  })
  await page.click('#recordStart')
  await page.waitForSelector('#recordStop:visible')
  if(samples)await page.evaluate(a=>window.playFixture(a),Array.from(samples))
  await page.waitForFunction(()=>document.querySelector('#recordTimer').textContent!=='00:00')
  await page.click('#recordStop')
  await page.waitForSelector('#recordUse:visible')
  const info=await page.textContent('#recordInfo')
  console.log('Recorded',info)
  assert.match(info,/送信目安/)
  const {name,type,data}=await page.evaluate(async()=>{
    const clip=window.testClip
    delete window.testClip
    return {name:clip.name,type:clip.type,data:Array.from(new Uint8Array(await clip.arrayBuffer()))}
  })
  const bytes=Uint8Array.from(data)
  assert.ok(bytes.length>64)
  assert.match(type,/^audio\//)
  assert.equal(detect(bytes,name,type),type)
  if(type==='audio/wav')assert.ok(bytes.subarray(44).some(v=>v!==0),'PCM signal')
  if(!samples)await page.screenshot({path:'test-results/record-review.png'})
  await page.locator('#recordPlayer').evaluate(async player=>{
    player.muted=true
    await player.play()
  })
  await page.waitForFunction(()=>document.querySelector('#recordPlayer').currentTime>0)
  await page.click('#recordUse')
  assert.equal(await page.textContent('#pick'),name)
  assert.equal(await page.getAttribute('#recordPlayer','src'),null)
  assert.notEqual(name,original)
  const {receiver,result,error}=await loopback(await prepare(new File([bytes],name,{type})))
  assert.ok(result?.confirmed,error)
  assert.deepEqual(receiver.verified,bytes)
  assert.equal(receiver.meta.mime,type)
  assert.equal(receiver.meta.name,name)
  console.log('PASS recording, preview playback, selection, acoustic loopback, SHA-256',type,bytes.length)
  if(samples)return
  await page.click('#drop')
  await page.click('#recordStart')
  await page.waitForSelector('#recordStop:visible')
  await page.waitForFunction(()=>document.querySelector('#recordTimer').textContent!=='00:00')
  await page.click('#recordStop')
  await page.click('#recordAgain')
  await page.waitForSelector('#recordStop:visible')
  await page.click('#sourceCancel')
  assert.equal(await page.textContent('#pick'),name)
  await page.selectOption('#link','one')
  await page.click('#start')
  await page.waitForFunction(()=>document.querySelector('#state').textContent==='送信中')
  await page.click('#stop')
  console.log('PASS mic denial, retake, cancel preserves previous selection, offline recording send')
}
