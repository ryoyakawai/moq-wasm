import { MoqtClientWrapper } from '@moqt/moqtClient';
import { AUTH_INFO } from './const';
import { getFormElement } from './utils';
import { postMetrics } from './metrics'

let client: MoqtClientWrapper | null = null;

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

export function setupClientObjectCallbacks(client: MoqtClientWrapper, type: 'video' | 'audio', trackAlias: number) {
  const handler = async (groupId: bigint, subgroupStreamObject: any) => {
    const receiverTimestamp = Date.now();

    const objectPayload = subgroupStreamObject.objectPayload;
    // Make sure objectPayload is actually a Uint8Array before trying to get its buffer
    if (! (objectPayload instanceof Uint8Array)) {
      console.error('objectPayload is not a Uint8Array:', objectPayload);
      return;
    }

    bitrateStats.totalBytesReceived += objectPayload.length;
    const now = Date.now();
    if (now - bitrateStats.lastLogTime >= 1000) {
      const mbps = (bitrateStats.totalBytesReceived * 8) / 1_000_000;
      //console.log(`[Bitrate] ${mbps.toFixed(2)} Mbps`);
      postMetrics( 'sub', 'bitrate',  mbps.toFixed(2) * 1000 )
      bitrateStats.totalBytesReceived = 0;
      bitrateStats.lastLogTime = now;
    }

    // Packet loss detection
    const trackAliasStr = trackAlias.toString();
    if (!packetLossStats[trackAliasStr]) {
      packetLossStats[trackAliasStr] = { lostPackets: 0, lastObjectId: -1 };
    }
    const stats = packetLossStats[trackAliasStr];
    const currentObjectId = Number(subgroupStreamObject.objectId);

    if (stats.lastObjectId !== -1 && currentObjectId > stats.lastObjectId + 1) {
      const lostCount = currentObjectId - stats.lastObjectId - 1;
      stats.lostPackets += lostCount;
      console.warn(`[Track: ${trackAlias}] Detected packet loss. Lost ${lostCount} packets. Total lost: ${stats.lostPackets}`);
    }
    stats.lastObjectId = currentObjectId;

    // Create a copy of subgroupStreamObject and replace objectPayload with its ArrayBuffer for transfer
    const subgroupStreamObjectForWorker = {
      ...subgroupStreamObject,
      objectPayload: objectPayload.buffer // Transfer the buffer
    };

    if (
      objectPayload.length === 0 ||
      subgroupStreamObject.objectStatus === 'EndOfGroup' ||
      subgroupStreamObject.objectStatus === 'EndOfTrackAndGroup' ||
      subgroupStreamObject.objectStatus === 'EndOfTrack'
    ) {
      return;
    }

    if (type === 'video') {
      videoDecoderWorker.postMessage({
        groupId,
        subgroupStreamObject: subgroupStreamObjectForWorker,
      }, [objectPayload.buffer]);
    } else {
      audioDecoderWorker.postMessage({
        groupId,
        subgroupStreamObject: subgroupStreamObjectForWorker
      }, [objectPayload.buffer]);
    }
  };
  client.setOnSubgroupObjectHandler(BigInt(trackAlias), handler)
}

export async function connect(url: string): Promise<MoqtClientWrapper> {
  client = new MoqtClientWrapper();
  client.setOnServerSetupHandler(async (serverSetup: any) => {
    console.log({ serverSetup });
  });
  await client.connect(url, { sendSetup: false });
  return client;
}

export function getClient(): MoqtClientWrapper | null {
    return client;
}
