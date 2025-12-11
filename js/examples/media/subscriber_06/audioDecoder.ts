function unpackMetaAndChunk(payload: Uint8Array): { meta: any; chunkArray: Uint8Array } {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const metaLen = view.getUint32(0)
  const metaBytes = payload.slice(4, 4 + metaLen)
  const metaJson = new TextDecoder().decode(metaBytes)
  const meta = JSON.parse(metaJson)
  const chunkArray = payload.slice(4 + metaLen)
  return { meta, chunkArray }
}
import { JitterBuffer } from './jitterBuffer'

function sendAudioDataMessage(audioData: AudioData): void {
  self.postMessage({ audioData })
  audioData.close()
}

let audioDecoder: AudioDecoder | undefined;

async function initializeAudioDecoder() {
  const init: AudioDecoderInit = {
    output: sendAudioDataMessage,
    error: (e: any) => {
      console.error('AudioDecoder error:', e);
      console.error('Error message:', e.message);
    }
  }
  const config = {
    codec: 'opus',
    sampleRate: 48000,
    numberOfChannels: 2,
  }
  const decoder = new AudioDecoder(init)
  decoder.configure(config)
  return decoder
}

namespace AudioDecoder {
  export type SubgroupStreamObject = {
    objectId: number
    objectPayloadLength: number
    objectPayload: Uint8Array
    objectStatus: any
  }
}

const POP_INTERVAL_MS = 20
const MIN_DELAY_MS = 50 // A larger buffer for audio to prevent underruns
const audioBuffer: { payload: AudioDecoder.SubgroupStreamObject, timestamp: number }[] = []
let audioIsLive = false

setInterval(() => {
  if (audioBuffer.length === 0) {
    audioIsLive = false
    return
  }

  if (!audioIsLive) {
    const oldest = audioBuffer[0]
    if (performance.now() - oldest.timestamp < MIN_DELAY_MS) {
      return // Wait to build buffer
    }
    audioIsLive = true
  }

  const entry = audioBuffer.shift()
  if (entry) {
    const delay = performance.now() - entry.timestamp;
    self.postMessage({ audioJitterBufferDelay: delay });
    decode(entry.payload)
  }
}, POP_INTERVAL_MS)

self.onmessage = async (event) => {
  const subgroupStreamObject: AudioDecoder.SubgroupStreamObject = {
    objectId: event.data.subgroupStreamObject.objectId,
    objectPayloadLength: event.data.subgroupStreamObject.objectPayloadLength,
    objectPayload: new Uint8Array(event.data.subgroupStreamObject.objectPayload as ArrayBuffer),
    objectStatus: event.data.subgroupStreamObject.objectStatus
  }
  
  const entry = {
    payload: subgroupStreamObject,
    timestamp: performance.now()
  };
  audioBuffer.push(entry);
}

async function decode(subgroupStreamObject: AudioDecoder.SubgroupStreamObject) {
  if (subgroupStreamObject.objectPayload.length === 0) {
    return
  }
  const { meta, chunkArray } = unpackMetaAndChunk(subgroupStreamObject.objectPayload);

  const encodedAudioChunk = new EncodedAudioChunk({
    type: meta.type,
    timestamp: meta.timestamp, // Use the timestamp from the metadata
    duration: meta.duration,
    data: chunkArray
  });

  if (!audioDecoder || audioDecoder.state === 'closed') {
    audioDecoder = await initializeAudioDecoder();
  }

  try {
    audioDecoder.decode(encodedAudioChunk);
  } catch (e) {
    console.error('Error decoding audio frame:', e);
  }
}
