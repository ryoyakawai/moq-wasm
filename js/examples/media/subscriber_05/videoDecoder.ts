function unpackMetaAndChunk(payload: Uint8Array): { meta: any; chunkArray: Uint8Array } {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const metaLen = view.getUint32(0)
  const metaBytes = payload.slice(4, 4 + metaLen)
  const metaJson = new TextDecoder().decode(metaBytes)
  const meta = JSON.parse(metaJson)
  const chunkArray = payload.slice(4 + metaLen)
  return { meta, chunkArray }
}
// 受信データのビットレート計測用
function createBitrateLogger() {
  let bytesThisSecond = 0
  let lastLogTime = performance.now()
  return {
    addBytes(byteLength: number) {
      bytesThisSecond += byteLength
      const now = performance.now()
      if (now - lastLogTime >= 1000) {
        const mbps = (bytesThisSecond * 8) / 1_000_000
        console.log(`Received bitrate: ${mbps.toFixed(2)} Mbps`)
        bytesThisSecond = 0
        lastLogTime = now
      }
    }
  }
}

const bitrateLogger = createBitrateLogger()
import { JitterBuffer } from './jitterBuffer'

// タイムスタンプを保持するためのキュー
const timestampQueue: number[] = [];

function sendVideoFrameMessage(frame: VideoFrame): void {
  const senderTimestamp = timestampQueue.shift(); // デコードが終わったらキューから取り出す
  self.postMessage({ frame, senderTimestamp });
  // frame.close() is called in ui.ts
}

async function initializeVideoDecoder(config: VideoDecoderConfig) {
  const init: VideoDecoderInit = {
    output: sendVideoFrameMessage,
    error: (e: any) => {
      console.log(e.message)
      videoDecoder = undefined
    }
  }

  const decoder = new VideoDecoder(init)
  await decoder.configure(config)
  return decoder
}

namespace VideoDecoder {
  export type SubgroupStreamObject = {
    objectId: number
    objectPayloadLength: number
    objectPayload: Uint8Array
    objectStatus: any
  }
}

// JitterBufferに格納するペイロードの型定義
interface JitterBufferPayload {
  subgroupStreamObject: VideoDecoder.SubgroupStreamObject;
  senderTimestamp: number;
}

const POP_INTERVAL_MS = 5
const jitterBuffer: JitterBuffer<JitterBufferPayload> = new JitterBuffer()

let waitingForKeyframe = true;

setInterval(() => {
  const payload = jitterBuffer.pop()
  if (payload) {
    decode(payload.subgroupStreamObject, payload.senderTimestamp)
  }
}, POP_INTERVAL_MS)

self.onmessage = async (event) => {
  const size = event.data.subgroupStreamObject.objectPayloadLength
  bitrateLogger.addBytes(size)

  const subgroupStreamObject: VideoDecoder.SubgroupStreamObject = {
    objectId: event.data.subgroupStreamObject.objectId,
    objectPayloadLength: event.data.subgroupStreamObject.objectPayloadLength,
    objectPayload: new Uint8Array(event.data.subgroupStreamObject.objectPayload as ArrayBuffer),
    objectStatus: event.data.subgroupStreamObject.objectStatus
  }

  const payload: JitterBufferPayload = {
    subgroupStreamObject: subgroupStreamObject,
    senderTimestamp: event.data.senderTimestamp
  };

  jitterBuffer.push(event.data.groupId, subgroupStreamObject.objectId, payload)
}

async function decode(subgroupStreamObject: VideoDecoder.SubgroupStreamObject, senderTimestamp: number) {
  const { meta, chunkArray } = unpackMetaAndChunk(subgroupStreamObject.objectPayload)

  // If we get a new configuration, we must re-initialize the decoder.
  if (meta.decoderConfig) {
    if (meta.decoderConfig.description) {
      // The description from JSON will be an object, convert it back to Uint8Array
      meta.decoderConfig.description = new Uint8Array(Object.values(meta.decoderConfig.description));
    }
    console.log('Received new decoder config. Re-initializing.', meta.decoderConfig);
    videoDecoder = await initializeVideoDecoder(meta.decoderConfig);
    waitingForKeyframe = true; // After a configure, we must wait for a keyframe.
  }

  // If the decoder isn't configured yet, we can't do anything.
  if (!videoDecoder || videoDecoder.state !== 'configured') {
    console.log('Decoder not configured. Waiting for a chunk with decoderConfig.');
    return;
  }

  // If we are waiting for a keyframe (after init or a seek), drop non-keyframes.
  if (waitingForKeyframe && meta.type !== 'key') {
    console.log('Waiting for keyframe, dropping non-key frame.');
    return;
  }

  // We got a keyframe, so we can stop waiting.
  if (meta.type === 'key') {
    waitingForKeyframe = false;
  }
  
  const encodedVideoChunk = new EncodedVideoChunk({
    type: meta.type,
    timestamp: meta.timestamp,
    duration: meta.duration,
    data: chunkArray
  })

  timestampQueue.push(senderTimestamp); // Add to queue before decoding
  try {
    videoDecoder.decode(encodedVideoChunk);
  } catch (e) {
    console.error("Error decoding frame:", e);
    // When a decode error occurs, we should probably wait for the next keyframe.
    waitingForKeyframe = true;
  }
}
