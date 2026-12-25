import {checkRecording} from './record-browser.js'
import {duplex} from './duplex.js'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {resolve,extname} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {frame,T,prepare} from '../src/protocol/frame.js'
import {modulate,Resampler,profiles,RATE} from '../src/modem/ofdm.js'

const {chromium}=createRequire(import.meta.url)('playwright')
const prefix='/Acoustic-file-transfer/'
const types={'.js':'text/javascript','.css':'text/css','.html':'text/html; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png'}
const publicURL=process.env.SONORA_URL
let server, base=publicURL
if(!base) {
  server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname
    const file=path.slice(prefix.length)||'index.html'
    if(!path.startsWith(prefix)||!/^[\w.-]+$/.test(file)||!types[extname(file)]||!existsSync('dist/'+file)) {
      res.writeHead(404).end();return
    }
    res.writeHead(200,{'content-type':types[extname(file)]});res.end(readFileSync('dist/'+file))
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  base='http://127.0.0.1:'+server.address().port+prefix
}
mkdirSync('test-results',{recursive:true})
const text='音波で送るテキスト。<script>throw Error("active content")</script>\n'
const file=await prepare(new File([text],'test.html',{type:'text/html'}),{duplex:false})
const pcm=[
  new Float32Array(RATE/2),
  modulate(frame(T.START,file.id,0,file.info)),
  modulate(frame(T.METADATA,file.id,0,file.info)),
  modulate(frame(T.DATA,file.id,0,file.data),profiles.normal),
  new Float32Array(RATE/2)
]
// Actual getUserMedia in Chromium, backed by a looping mono PCM fixture.
const rs=new Resampler(RATE,48000)
const samples=pcm.map(x=>rs.feed(x))
const n=samples.reduce((s,x)=>s+x.length,0)*2
const wav=Buffer.alloc(n+44)
wav.write('RIFF');wav.writeUInt32LE(n+36,4);wav.write('WAVEfmt ',8)
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);wav.writeUInt16LE(2,32)
wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(n,40)
let index=44
for(const a of samples)for(const x of a){wav.writeInt16LE(Math.round(x*23000),index);index+=2}
const microphone=resolve('test-results/channel.wav')
writeFileSync(microphone,wav)
let browser,page
const errors=[]
function monitor(page) {
  page.on('pageerror',e=>{console.log(e.stack);errors.push(e.message)})
  page.on('console',m=>{if(m.type()==='error'){console.log(m.text());errors.push(m.text())}})
  page.setDefaultTimeout(15000)
}
const label=(page,id,value)=>page.waitForFunction(([id,value])=>document.getElementById(id)?.textContent.includes(value),[id,value])
async function checkInput(page) {
  await page.click('#receive')
  await page.click('#start')
  await page.waitForSelector('#save:visible')
  const pipeline=await page.textContent('#actual')
  console.log(pipeline)
  if(page.url().startsWith('file:')) assert.match(pipeline,/AudioWorklet|ScriptProcessor/)
  else assert.match(pipeline,/AudioWorklet/)
  assert.equal(await page.textContent('#preview pre'),text)
  assert.equal(await page.locator('#preview script').count(),0)
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#save')])
  assert.equal(readFileSync(await download.path(),'utf8'),text)
  assert.equal(download.suggestedFilename(),'test.html')
  console.log('PASS microphone → Web Audio → Worker → SHA-256 → text preview and byte-exact download')
}
try {
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined,
    args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+microphone]})
  console.log('Browser',browser.version(),base)
  const context=await browser.newContext({acceptDownloads:true,viewport:{width:1366,height:875}})
  page=await context.newPage()
  monitor(page)
  const response=await page.goto(base)
  assert.equal(response.status(),200)
  await label(page,'offline','オフライン対応')
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null)
  for (const width of [1366,820,390,320]) {
    await page.setViewportSize({width,height:875})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow '+width)
    if(width===1366 || width===390) await page.screenshot({path:'test-results/'+width+'.png',fullPage:true})
  }
  await page.setViewportSize({width:390,height:844})
  await page.click('#settings')
  await page.click('#customBox summary');await page.fill('#low','1200')
  await page.click('#options .primary')
  await page.selectOption('#mode','normal')
  await page.selectOption('#link','one')
  await page.click('#drop')
  const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.click('#sourceBrowse')])
  await picker.setFiles({name:'bytes.bin',mimeType:'application/octet-stream',buffer:Buffer.from(Array.from({length:256},(_,i)=>i))})
  await label(page,'pick','bytes.bin')
  await page.click('#start')
  await label(page,'state','送信中')
  await page.click('#pause');await label(page,'state','一時停止')
  await page.click('#pause');await label(page,'state','送信中')
  await page.click('#stop')
  console.log('PASS layouts, settings, file selection, playback, pause/resume and stop')
  await context.setOffline(true)
  await page.reload()
  await label(page,'offline','オフライン対応')
  console.log('PASS service worker under project subpath, offline reload')
  await checkRecording(page)
  await checkInput(page)
  await context.setOffline(false)
  if (!publicURL) {
    await page.goto(pathToFileURL(resolve('dist/Sonora.html')).href)
    await label(page,'offline','単体版')
    await checkInput(page)
    console.log('PASS standalone HTML on file URL')
  }
  await duplex(context,base,monitor)
  assert.deepEqual(errors,[])
} catch(e) {
  if(page)console.log((await page.locator('body').innerText()).slice(0,1500),await page.textContent('#actual'))
  throw e
} finally {
  await browser?.close()
  server?.close()
}
