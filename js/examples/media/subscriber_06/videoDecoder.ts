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

function sendVideoFrameMessage(frame: VideoFrame): void {
  // The frame's timestamp is in microseconds, which was set from the sender's timestamp.
  // Convert it back to milliseconds for latency calculation on the main thread.
  const senderTimestamp = frame.timestamp / 1000;
  self.postMessage({ frame, senderTimestamp }, [frame]);
  // frame.close() is called in ui.ts
}

let videoDecoder: VideoDecoder | undefined;
let isWaitingForKeyframe = true;

const HW_VIDEO_DECODER_CONFIG: VideoDecoderConfig = {
  codec: 'avc1.640028', // H.264 High Profile (matching publisher)
  width: 1920,
  height: 1080,
  hardwareAcceleration: 'prefer-hardware',
};

const SW_VIDEO_DECODER_CONFIG: VideoDecoderConfig = {
  codec: 'avc1.640028', // H.264 High Profile (matching publisher)
  width: 1920,
  height: 1080,
};

async function initializeVideoDecoder() {
  const init: VideoDecoderInit = {
    output: sendVideoFrameMessage,
    error: (e: any) => {
      console.error('VideoDecoder error:', e);
      console.error('Error message:', e.message);
      videoDecoder = undefined;
    }
  };

  let config = HW_VIDEO_DECODER_CONFIG;
  let support = await VideoDecoder.isConfigSupported(config);
  if (!support) {
    console.warn('Hardware-accelerated config not supported, falling back to software.');
    config = SW_VIDEO_DECODER_CONFIG;
    support = await VideoDecoder.isConfigSupported(config);
  }

  if (!support) {
    console.error('VideoDecoder config not supported', config);
    return;
  }

  console.log(`Initializing VideoDecoder with config:`, config);
  const decoder = new VideoDecoder(init);
  await decoder.configure(config);
  return decoder;
}

namespace VideoDecoder {
  export type SubgroupStreamObject = {
    objectId: number
    objectPayloadLength: number
    objectPayload: Uint8Array
    objectStatus: any
  }
}

const POP_INTERVAL_MS = 5
// const jitterBuffer: JitterBuffer<VideoDecoder.SubgroupStreamObject> = new JitterBuffer()

// let lastLogTime = 0;
// setInterval(() => {
//   const result = jitterBuffer.pop()
//   if (result) {
//     decode(result.object)
//     self.postMessage({ jitterBufferDelay: result.delay });
//   }

//   // Log decoder queue size every second
//   const now = performance.now();
//   if (videoDecoder && videoDecoder.state === 'configured' && now - lastLogTime > 1000) {
//     console.log(`Video decoder queue size: ${videoDecoder.decodeQueueSize}`);
//     lastLogTime = now;
//   }
// }, POP_INTERVAL_MS)

self.onmessage = async (event) => {
  const size = event.data.subgroupStreamObject.objectPayload.byteLength
  bitrateLogger.addBytes(size)
  const subgroupStreamObject: VideoDecoder.SubgroupStreamObject = {
    objectId: event.data.subgroupStreamObject.objectId,
    objectPayloadLength: event.data.subgroupStreamObject.objectPayloadLength,
    objectPayload: new Uint8Array(event.data.subgroupStreamObject.objectPayload as ArrayBuffer),
    objectStatus: event.data.subgroupStreamObject.objectStatus
  }

  // Bypass jitter buffer and decode immediately
  decode(subgroupStreamObject)
}

async function decode(subgroupStreamObject: VideoDecoder.SubgroupStreamObject) {
  const { meta, chunkArray } = unpackMetaAndChunk(subgroupStreamObject.objectPayload)

  if (meta.decoderConfig) {
    console.log('Received new decoderConfig in metadata:', meta.decoderConfig);
  }

  if (isWaitingForKeyframe) {
    if (meta.type !== 'key') {
      console.log('Waiting for keyframe, dropping non-key frame.');
      return;
    }
    console.log('Keyframe received, initializing decoder.');
    videoDecoder = await initializeVideoDecoder();
    if (!videoDecoder) {
        console.error('Failed to initialize video decoder');
        isWaitingForKeyframe = true;
        return;
    }
    isWaitingForKeyframe = false;
  }

  if (!videoDecoder || videoDecoder.state === 'closed') {
      console.log('Decoder is closed, waiting for a new keyframe.');
      isWaitingForKeyframe = true;
      return;
  }

  const encodedVideoChunk = new EncodedVideoChunk({
    type: meta.type,
    timestamp: meta.timestamp, // Use the timestamp from the metadata
    duration: meta.duration,
    data: chunkArray
  })

  try {
    videoDecoder.decode(encodedVideoChunk);
  } catch (e) {
    console.error('Error decoding frame:', e);
    isWaitingForKeyframe = true;
    if(videoDecoder) videoDecoder.close();
    videoDecoder = undefined;
  }
}
