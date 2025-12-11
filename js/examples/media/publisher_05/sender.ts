import { postMetrics } from '../subscriber_05/metrics'

function packMetaAndChunk(
  chunk: EncodedVideoChunk | EncodedAudioChunk,
  metadata?: EncodedVideoChunkMetadata
): Uint8Array {
  const meta: any = { type: chunk.type, timestamp: chunk.timestamp, duration: chunk.duration ?? 0 }
  if (metadata && metadata.decoderConfig) {
    meta.decoderConfig = {
      codec: metadata.decoderConfig.codec,
      description: metadata.decoderConfig.description,
      width: metadata.decoderConfig.width,
      height: metadata.decoderConfig.height
    }
  }
  const metaJson = JSON.stringify(meta)
  const metaBytes = new TextEncoder().encode(metaJson)
  const metaLen = metaBytes.length

  // chunkデータをUint8Arrayに変換
  const chunkArray = new Uint8Array(chunk.byteLength)
  chunk.copyTo(chunkArray)

  const totalLen = 4 + metaLen + chunkArray.length
  const payload = new Uint8Array(totalLen)
  const view = new DataView(payload.buffer)
  view.setUint32(0, metaLen) // 先頭4バイトにメタデータ長
  payload.set(metaBytes, 4)
  payload.set(chunkArray, 4 + metaLen)
  return payload
}
// chunkDataのビットレート計測用
function createChunkDataBitrateLogger() {
  let bytesThisSecond = 0
  let lastLogTime = performance.now()
  return {
    addBytes(byteLength: number) {
      bytesThisSecond += byteLength
      const now = performance.now()
      if (now - lastLogTime >= 1000) {
        const mbps = (bytesThisSecond * 8) / 1_000_000
        console.log(`chunkData bitrate: ${mbps.toFixed(2)} Mbps`)
        postMetrics(  'pub', 'bitrate',  mbps.toFixed(2) * 1000 )
        bytesThisSecond = 0
        lastLogTime = now
      }
    }
  }
}

const chunkDataBitrateLogger = createChunkDataBitrateLogger()
import { MOQTClient } from '../../../pkg/moqt_client_sample'
import { KEYFRAME_INTERVAL } from './const'

let sendQueue = Promise.resolve()

let currentVideoId = {
  groupId: BigInt(0),
  subgroupId: BigInt(0),
  objectId: BigInt(0)
}

let currentAudioId = {
  groupId: BigInt(0),
  subgroupId: BigInt(0),
  objectId: BigInt(0)
}

export async function sendVideoObjectMessage(
  trackAlias: bigint,
  groupId: bigint,
  subgroupId: bigint,
  objectId: bigint,
  chunk: EncodedVideoChunk,
  metadata: EncodedVideoChunkMetadata | undefined,
  client: MOQTClient
) {
  sendQueue = sendQueue.then(async () => {
    chunkDataBitrateLogger.addBytes(chunk.byteLength)
    const payload = packMetaAndChunk(chunk, metadata)
    await client.sendSubgroupStreamObject(
      BigInt(trackAlias),
      groupId,
      subgroupId,
      objectId,
      undefined,
      payload
    )

    // groupIdが変わったら、EndOfGroupを送信
    if (groupId > currentVideoId.groupId) {
      if (currentVideoId.groupId > 0) {
        try {
          await client.sendSubgroupStreamObject(
            BigInt(trackAlias),
            currentVideoId.groupId,
            BigInt(0),
            BigInt(KEYFRAME_INTERVAL),
            3, // 0x3: EndOfGroup
            Uint8Array.from([])
          )
          console.log('send Video Object(ObjectStatus=EndOfGroup)')
        } catch (e) {
          console.warn('Expected error sending Video EndOfGroup:', e)
        }
      }
    }

    currentVideoId = { groupId, subgroupId, objectId }
  }).catch(e => console.error('Error in Video sendQueue:', e))
  
  await sendQueue
}

export async function sendAudioObjectMessage(
  trackAlias: bigint,
  groupId: bigint,
  subgroupId: bigint,
  objectId: bigint,
  chunk: EncodedAudioChunk,
  metadata: EncodedAudioChunkMetadata | undefined,
  client: MOQTClient
) {
  sendQueue = sendQueue.then(async () => {
    const payload = packMetaAndChunk(chunk, metadata)

    await client.sendSubgroupStreamObject(
      BigInt(trackAlias),
      groupId,
      subgroupId,
      objectId,
      undefined,
      payload
    )

    // groupIdが変わったら、EndOfGroupを送信
    if (groupId > currentAudioId.groupId) {
      if (currentAudioId.groupId > 0) {
        try {
          // Audioの終了信号を送信 (objectIdは適当な大きな値、status=3)
          await client.sendSubgroupStreamObject(
            BigInt(trackAlias),
            currentAudioId.groupId,
            BigInt(0),
            BigInt(1000), // Sufficiently large objectId
            3, // 0x3: EndOfGroup
            Uint8Array.from([])
          )
          console.log('send Audio Object(ObjectStatus=EndOfGroup)')
        } catch (e) {
          console.warn('Expected error sending Audio EndOfGroup:', e)
        }
      }
    }

    currentAudioId = { groupId, subgroupId, objectId }
  }).catch(e => console.error('Error in Audio sendQueue:', e))

  await sendQueue
}
