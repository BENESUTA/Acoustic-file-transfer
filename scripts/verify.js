import {readFileSync, readdirSync} from 'node:fs'
import {Script} from 'node:vm'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const read=f=>readFileSync('dist/'+f,'utf8')
const list=readdirSync('dist')
for(const f of list) if(f.endsWith('.js'))new Script(read(f),{filename:f})
const sw=read('sw.js')
for(const f of list) if(f!=='sw.js')assert.ok(sw.includes('"'+f+'"'),f)
for(const a of JSON.parse(read('app.webmanifest')).icons) assert.ok(list.includes(a.src.slice(2)))
for (const f of ['index.html','Sonora.html']) {
  const body=read(f)
  const ids=Array.from(body.matchAll(/\bid="([^"]+)"/g),m=>m[1])
  assert.equal(new Set(ids).size,ids.length)
  for(const m of read('app.js').matchAll(/\$\('([\w-]+)'\)/g))assert.ok(ids.includes(m[1]),m[1])
  if(f==='index.html') {
    for (const m of body.matchAll(/(?:src|href)="\.\/([^"]+)"/g))assert.ok(list.includes(m[1]))
    continue
  }
  assert.doesNotMatch(body,/(?:src|href)="\.\//)
  for(const tag of ['script','style']){
    const src=body.split('<'+tag+'>')[1].split('</'+tag+'>')[0]
    if(tag==='script')new Script(src)
    assert.ok(body.includes('sha256-'+createHash('sha256').update(src).digest('base64')))
  }
}
console.log('Verified distribution, offline list, script syntax, DOM IDs and inline CSP.')
