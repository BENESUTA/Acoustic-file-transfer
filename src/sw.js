const prefix='sonora:'+self.registration.scope+':'
const cacheName=prefix+'__VERSION__'
const assets=/*ASSETS*/ []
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
