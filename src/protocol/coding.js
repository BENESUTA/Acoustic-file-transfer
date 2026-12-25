// CRC-32/ISO-HDLC and CRC-16/CCITT-FALSE
const crcTable = Uint32Array.from({length:256}, (_, x) => {
  for (let i = 0; i < 8; i++) x = (x >>> 1) ^ (x & 1 ? 0xedb88320 : 0)
  return x
})
export function crc32(bytes) {
  let c = -1
  for (const b of bytes) c = (c >>> 8) ^ crcTable[(c ^ b) & 255]
  return ~c >>> 0
}
export function crc16(bytes) {
  let c = 65535
  for (const b of bytes) {
    c ^= b << 8
    for (let i = 0; i < 8; i++) c = ((c << 1) ^ (c & 32768 ? 0x1021 : 0)) & 65535
  }
  return c
}

// K=7, generators 171 and 133 octal, six terminating zeros.
// Puncturing keeps both branches on even steps, only the first on odd ones.
function parity(x) {
  x ^= x >>> 4
  x ^= x >>> 2
  return (x ^ (x >>> 1)) & 1
}
const signA = Int8Array.from({length:128}, (_, i) => 1 - 2 * parity(i & 0o171))
const signB = Int8Array.from({length:128}, (_, i) => 1 - 2 * parity(i & 0o133))
export const codedSize = (bytes, fast) => (bytes * 8 + 6) * (fast ? 1.5 : 2)
export function encode(bytes, fast = false) {
  const bits = new Uint8Array(codedSize(bytes.length, fast))
  let state = 0, j = 0
  for (let i = 0; i < bytes.length * 8 + 6; i++) {
    state = ((state << 1) & 126) | ((bytes[i >> 3] >> (7 - (i & 7))) & 1)
    bits[j++] = signA[state] < 0
    if (!fast || !(i & 1)) bits[j++] = signB[state] < 0
  }
  return bits
}

// Soft decisions, positive = zero. Store only one predecessor byte per state.
export function viterbi(soft, size, fast = false) {
  const steps = size * 8 + 6
  if (soft.length !== codedSize(size, fast)) throw Error('Invalid codeword size')
  const path = new Uint8Array(steps * 64)
  let prev = new Float32Array(64).fill(-Infinity), next = new Float32Array(64)
  prev[0] = 0
  for (let t = 0, j = 0; t < steps; t++) {
    const a = soft[j++], b = fast && t % 2 ? 0 : soft[j++]
    for (let s = 0; s < 64; s++) {
      const m = a * signA[s] + b * signB[s], p = s >> 1
      const left = prev[p] + m, right = prev[p+32] - m
      const take = right > left
      next[s] = take ? right : left
      path[t*64+s] = take ? p+32 : p
    }
    const tmp = prev
    prev = next
    next = tmp
  }
  const bytes = new Uint8Array(size)
  let state = 0
  for (let t = steps - 1; t >= 0; t--) {
    if (t < size * 8) bytes[t >> 3] |= (state & 1) << (7 - (t & 7))
    state = path[t*64+state]
  }
  const code = encode(bytes, fast)
  let corrected = 0
  for (let i = 0; i < code.length; i++) corrected += code[i] !== +(soft[i] < 0)
  return {bytes, corrected, coded: code.length}
}

// Deterministic Fisher-Yates permutation spreads bursts across trellis steps.
export function shuffle(input, reverse = false) {
  const n = input.length, order = new Uint16Array(n)
  const out = reverse ? new Float32Array(n) : new Uint8Array(n)
  let seed=0xaef1235
  for (let i=0;i<n;i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
    const j=(seed>>>0)%(i+1)
    order[i]=order[j]; order[j]=i
  }
  let x=0xace1
  for (let i=0;i<n;i++) {
    x = (x >>> 1) ^ ((x & 1) ? 0xb400 : 0)
    if (reverse) out[order[i]] = x & 1 ? -input[i] : input[i]
    else out[i] = input[order[i]] ^ (x & 1)
  }
  return out
}
