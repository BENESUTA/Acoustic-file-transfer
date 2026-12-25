// In-place radix-2 FFT. One plan per supported transform length.
const plans = new Map()
function plan(n) {
  if (plans.has(n)) return plans.get(n)
  if (n < 2 || (n & (n-1))) throw Error('FFT length')
  const cos = new Float64Array(n/2), sin = new Float64Array(n/2), rev = new Uint16Array(n)
  for (let i=0; i<n/2; i++) {
    cos[i] = Math.cos(2*Math.PI*i/n)
    sin[i] = Math.sin(2*Math.PI*i/n)
  }
  for (let i=1; i<n; i++) rev[i] = (rev[i>>1] >> 1) | ((i & 1) * n/2)
  const p = {cos, sin, rev}
  plans.set(n, p)
  return p
}
export function fft(re, im, inverse = false) {
  const n = re.length, {cos,sin,rev} = plan(n)
  for (let i=0; i<n; i++) {
    const j=rev[i]
    if (j <= i) continue
    let x=re[i]; re[i]=re[j]; re[j]=x
    x=im[i]; im[i]=im[j]; im[j]=x
  }
  for (let h=1; h<n; h*=2) {
    const step=n/(2*h)
    for (let i=0; i<n; i+=2*h) {
      for (let k=0; k<h; k++) {
        const a=i+k, b=a+h, c=cos[k*step], s=inverse ? sin[k*step] : -sin[k*step]
        const x=c*re[b]-s*im[b], y=s*re[b]+c*im[b]
        re[b]=re[a]-x; im[b]=im[a]-y
        re[a]+=x; im[a]+=y
      }
    }
  }
  if (inverse) for (let i=0; i<n; i++) { re[i]/=n; im[i]/=n }
}
