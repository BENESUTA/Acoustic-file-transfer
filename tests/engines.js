import {checkRecording} from './record-browser.js'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {readFileSync,existsSync} from 'node:fs'
import {extname} from 'node:path'
import assert from 'node:assert/strict'
import {frame,prepare,T} from '../src/protocol/frame.js'
import {modulate,profiles} from '../src/modem/ofdm.js'
const {firefox,webkit}=createRequire(import.meta.url)('playwright')
const prefix='/Acoustic-file-transfer/'
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png'}
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost').pathname
  const file=url.slice(prefix.length)||'index.html'
  if (file==='fixture.js') {
    res.writeHead(200,{'content-type':'text/javascript'});res.end('('+fixture.toString()+')()');return
  }
  if (file==='index.html') {
    res.writeHead(200,{'content-type':mime['.html']})
    res.end(readFileSync('dist/index.html','utf8').replace('<script defer','<script src="./fixture.js"></script><script defer'))
    return
  }
  if(!url.startsWith(prefix)||!/^[-.\w]+$/.test(file)||!mime[extname(file)]||!existsSync('dist/'+file)){
    res.writeHead(404).end();return
  }
  res.writeHead(200,{'content-type':mime[extname(file)]});res.end(readFileSync('dist/'+file))
})
const b=Buffer.from('Sonora 音響試験')
const f=await prepare(new File([b],'mic.txt',{type:'text/plain'}),{duplex:false})
const x=modulate(frame(T.START,f.id,0,f.info))
const y=modulate(frame(T.DATA,f.id,0,f.data),profiles.normal)
const samples=new Float32Array(x.length+y.length+24000)
samples.set(x,12000);samples.set(y,12000+x.length)
await new Promise(r=>server.listen(0,'127.0.0.1',r))
try {
  for(const engine of [firefox,webkit]) {
    const browser=await engine.launch()
    const page=await browser.newPage({viewport:{width:375,height:760}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(18000)
    try {
      // A generated MediaStream substitutes for a hardware microphone.
      page.on('console',m=>console.log(engine.name(),m.text().slice(0,210)))
      const res=await page.goto('http://127.0.0.1:'+server.address().port+prefix)
      assert.equal(res.status(),200)
      await page.waitForFunction(()=>document.getElementById('offline').classList.contains('ready'))
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
      await page.click('#receive'); await page.click('#start')
      await page.waitForFunction(()=>document.getElementById('status').textContent==='信号待ち')
      await page.evaluate(a=>window.playFixture(a),Array.from(samples))
      await page.waitForSelector('#save:visible')
      assert.equal(await page.textContent('#preview pre'),b.toString())
      await page.click('#send')
      await checkRecording(page,samples)
      assert.deepEqual(errors,[])
      console.log('PASS',engine.name(),browser.version(),await page.textContent('#actual'))
    }catch(e) {
      console.error(engine.name(),errors,await page.locator('body').innerText(),await page.textContent('#actual'))
      console.error(e)
      process.exitCode=1
    }finally{await browser.close()}
  }
} finally {server.close()}

function fixture() {
  const Original=window.AudioContext
  let context
  window.AudioContext=class extends Original {
    constructor(opts) {
      super(opts);context=this
      console.log('AudioContext',this.state)
      this.addEventListener('statechange',()=>console.log('State',this.state))
    }
  }
  console.log('Installing virtual input',!!navigator.mediaDevices)
  Object.defineProperty(Object.getPrototypeOf(navigator.mediaDevices),'getUserMedia',{value:async()=>{
    if(!context || context.state==='closed')context=new window.AudioContext()
    await context.resume()
    console.log('Virtual mic requested',context.state)
    const virtual=context.createMediaStreamDestination()
    window.playFixture=samples=>{
      const audio=context.createBuffer(1,samples.length,24000)
      audio.copyToChannel(Float32Array.from(samples),0)
      const source=context.createBufferSource()
      source.buffer=audio
      source.loop=true
      source.connect(virtual)
      source.start()
    }
    return virtual.stream
  }})
}
