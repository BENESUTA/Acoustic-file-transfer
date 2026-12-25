const prefix='sonora:'+self.registration.scope+':'
const cacheName=prefix+'6dd82e2121e518f5'
const assets=["index.html","style.css","app.js","codec.js","capture.js","icon.svg","app.webmanifest","icon-192.png","icon-512.png","Sonora.html"]
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const cache=await caches.open(cacheName)
  await cache.addAll(assets.map(path=>new Request(new URL(path,self.registration.scope),{cache:'reload'})))
})()))
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  for(const key of await caches.keys()) if(key.startsWith(prefix)&&key!==cacheName)await caches.delete(key)
  await self.clients.claim()
})()))
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return
  const url=new URL(e.request.url)
  const scope=self.registration.scope
  if (!url.href.startsWith(scope)) return
  const local=url.origin+url.pathname
  const target=local===scope?scope+'index.html':local
  if (!assets.includes(target.slice(scope.length))) return
  e.respondWith((async()=>{
    const hit=await (await caches.open(cacheName)).match(target)
    return hit||fetch(e.request)
  })())
})
