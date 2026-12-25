import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs'
import {resolve,dirname,relative} from 'node:path'
import {createHash} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {crc32} from '../src/protocol/coding.js'
const read=f=>readFileSync(f,'utf8')
const sha=s=>createHash('sha256').update(s).digest('base64')
const assets=[]
const write=(name,src)=>{writeFileSync('dist/'+name,src);assets.push(name)}
rmSync('dist',{recursive:true,force:true});mkdirSync('dist')

// Our source uses only static named imports and named declaration exports.
// Keep each module in its own closure. Refuse unsupported syntax rather than eval.
function bundle(entry) {
  const seen=new Map(), exportsById=new Map(), chunks=[]
  function build(path) {
    if(seen.has(path))return seen.get(path)
    const id='module'+seen.size
    seen.set(path,id)
    const keys=[]
    const body=read(path)
      .replace(/^import\s+(\{[^}]+\})\s+from\s+['"](.+)['"]$/gm,(_,names,file)=>
        {
          const child=build(resolve(dirname(path),file))
          for(const name of names.slice(1,-1).split(',').map(s=>s.trim())) {
            if(!exportsById.get(child)?.includes(name))throw Error('Missing bundled export '+name+' from '+file)
          }
          return 'const '+names+'='+child
        })
      .replace(/^export ((?:async )?(?:function|const|class) ([\w$]+))/gm,(_,decl,key)=>{keys.push(key);return decl})
    if (/^(?:import|export) /m.test(body))throw Error('Unsupported syntax in '+path)
    exportsById.set(id,keys)
    chunks.push('// '+relative('src',path)+'\nconst '+id+'=(()=>{\n'+body+'\nreturn {'+keys.join(',')+'}\n})()')
    return id
  }
  build(resolve('src',entry))
  return "(()=>{\n'use strict'\n"+chunks.join('\n')+'\n})()'
}

// Rasterize the six round bars of the app mark for PWA launchers.
function icon(n) {
  const data=Buffer.alloc(n*(n*4+1)), bars=[3,10,17,12,7,3]
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) {
    const px=(x+0.5)*64/n, py=(y+0.5)*64/n
    let t=0
    for(let k=0;k<6;k++) {
      const d=Math.hypot(px-(12+k*8),Math.max(0,Math.abs(py-32)-bars[k]))
      t=Math.max(t,Math.min(1,(2.5-d)*n/64+0.5))
    }
    const offset=y*(n*4+1)+x*4+1
    for(const [i,c] of [33,95,246,255].entries())data[offset+i]=Math.round(c+(255-c)*t)
  }
  const word=v=>{const a=Buffer.alloc(4);a.writeUInt32BE(v);return a}
  const chunk=(name,b)=>{const x=Buffer.concat([Buffer.from(name),b]);return Buffer.concat([word(b.length),x,word(crc32(x))])}
  const hdr=Buffer.concat([word(n),word(n),Buffer.from([8,6,0,0,0])])
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',hdr),chunk('IDAT',deflateSync(data)),chunk('IEND',Buffer.alloc(0))])
}

const html=read('src/index.html'), css=read('src/style.css'), svg=read('src/icon.svg')
const app=bundle('app.js'), codec=bundle('workers/codec.js'), capture=read('src/workers/capture.js')
write('index.html',html);write('style.css',css);write('app.js',app)
write('codec.js',codec);write('capture.js',capture);write('icon.svg',svg)
write('app.webmanifest',read('src/app.webmanifest'))
for(const n of [192,512])write('icon-'+n+'.png',icon(n))
const inline=('globalThis.sonoraEmbedded='+JSON.stringify({codec,capture})+';\n'+app).replace(/<\/script/gi,'<\\/script')
const single=html
  .replace(/<a [^>]*id="standalone"[^>]*>[^<]+<\/a>/,'')
  .replace('<link rel="manifest" href="./app.webmanifest">','')
  .replace('./icon.svg','data:image/svg+xml,'+encodeURIComponent(svg))
  .replace('<link rel="stylesheet" href="./style.css">',()=>'<style>'+css+'</style>')
  .replace("script-src 'self'", "script-src blob: 'sha256-"+sha(inline)+"'")
  .replace("style-src 'self'", "style-src 'sha256-"+sha(css)+"'")
  .replace("connect-src 'self'", "connect-src 'none'")
  .replace('<script defer src="./app.js"></script>','')
  .replace('</body>',()=>'<script>'+inline+'</script>\n</body>')
write('Sonora.html',single)
const sw=read('src/sw.js')
const version=createHash('sha256').update(sw)
for(const path of assets)version.update(path).update(readFileSync('dist/'+path))
const v=version.digest('hex').slice(0,16)
write('sw.js',sw.replace('__VERSION__',v).replace('/*ASSETS*/ []',JSON.stringify(assets)))
console.log('Sonora',v,assets.length,'assets')
