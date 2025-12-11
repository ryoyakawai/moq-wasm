
import init, { MOQTClient } from '../../../pkg/moqt_client_sample';
import { AUTH_INFO } from './const';
import { getFormElement } from './utils';
import { postMetrics } from './metrics'

let client: MOQTClient | null = null;

const jitterStats: {
  [trackAlias: number]: {
    lastArrivalTime?: number;
    lastSenderTimestamp?: number;
    jitter?: number;
  };
} = {};

const bitrateStats: {
  totalBytesReceived: number;
  lastLogTime: number;
} = {
  totalBytesReceived: 0,
  lastLogTime: Date.now(),
};

export const audioDecoderWorker = new Worker(new URL('./audioDecoder.ts', import.meta.url), { type: 'module' });
export const videoDecoderWorker = new Worker(new URL('./videoDecoder.ts', import.meta.url), { type: 'module' });

const packetLossStats: {
  [trackAlias: string]: {
    lostPackets: number;
    lastObjectId: number;
  };
} = {};

export function getPacketLossStats() {
  return packetLossStats;
}

export function setupStreamForwarders(client: MOQTClient) {
  client.onAnnounce((announce: any) => {
    console.log('onAnnounce', announce);
  });

  client.onSubgroupStreamHeader(async (subgroupStreamHeader: any) => {
    //console.log({ subgroupStreamHeader })
  });

  client.onSubgroupStreamObject(
    async (trackAlias: bigint, groupId: bigint, subgroupStreamObject: any) => {
      const trackType = Number(trackAlias) === 0 ? 'video' : 'audio'
      const receiverTimestamp = Date.now();
      const senderTimestamp = Number(subgroupStreamObject.timestamp_ms);

      if (!jitterStats[trackAlias]) {
        jitterStats[trackAlias] = {};
      }

      const stats = jitterStats[trackAlias];
      const transitTime = receiverTimestamp - senderTimestamp;

      if (
        stats.lastArrivalTime !== undefined &&
        stats.lastSenderTimestamp !== undefined
      ) {
        const lastTransitTime = stats.lastArrivalTime - stats.lastSenderTimestamp;
        const transitTimeDifference = transitTime - lastTransitTime;

        let jitter = stats.jitter || 0;
        jitter += (Math.abs(transitTimeDifference) - jitter) / 16.0;
        stats.jitter = jitter;
          postMetrics( 'sub', `transmit_time_track${trackAlias}`,  transitTime.toFixed(2) )
          postMetrics( 'sub', `jitter_track${trackAlias}`,  jitter.toFixed(2) )
          //console.log(
          //`[Track: ${trackAlias}] Transit Time: ${transitTime.toFixed(
          //  2)}ms, Jitter: ${jitter.toFixed(2)}ms`);
      }

      stats.lastArrivalTime = receiverTimestamp;
      stats.lastSenderTimestamp = senderTimestamp;

      // Bitrate calculation
      bitrateStats.totalBytesReceived += subgroupStreamObject.object_payload_length;
      const now = Date.now();
      if (now - bitrateStats.lastLogTime >= 1000) {
        const mbps = (bitrateStats.totalBytesReceived * 8) / 1_000_000;
        //console.log(`[Bitrate] ${mbps.toFixed(2)} Mbps`);
        postMetrics( 'sub', 'bitrate',  mbps.toFixed(2) * 1000 )
        bitrateStats.totalBytesReceived = 0;
        bitrateStats.lastLogTime = now;
      }

      if (trackType === 'video') { // video
        if (
          subgroupStreamObject.object_payload_length === 0 ||
          subgroupStreamObject.object_status === 'EndOfGroup' ||
          subgroupStreamObject.object_status === 'EndOfTrackAndGroup' ||
          subgroupStreamObject.object_status === 'EndOfTrack'
        ) {
          return;
        }

        videoDecoderWorker.postMessage({
          groupId,
          subgroupStreamObject,
          senderTimestamp: senderTimestamp,
        });
      } else if (trackType === 'audio') { // audio
        if (subgroupStreamObject.object_payload_length === 0) {
            return;
        }
        audioDecoderWorker.postMessage({
          groupId,
          subgroupStreamObject
        });
      }
    }
  );
}

export async function connect(url: string): Promise<MOQTClient> {
  client = new MOQTClient(url);
  await client.start();
  return client;
}

export function getClient(): MOQTClient | null {
    return client;
}

export async function initialize() {
    await init();
}
