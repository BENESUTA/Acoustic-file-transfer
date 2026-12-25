// Capture only. No microphone samples are copied into the output channel.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.i=0
    this.data=new Float32Array(1024)
  }
  process(inputs) {
    const input=inputs[0]
    if (!input?.length) return true
    const left=input[0],right=input[1]||left
    for (let k=0;k<left.length;k++) {
      this.data[this.i++]=(left[k]+right[k])*0.5
      if (this.i===this.data.length) {
        this.port.postMessage(this.data,[this.data.buffer])
        this.i=0
        this.data=new Float32Array(1024)
      }
    }
    return true
  }
}
registerProcessor('sonora-capture',Capture)
