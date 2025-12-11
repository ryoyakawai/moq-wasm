const DEFAULT_MIN_DELAY_MS = 20
const DEFAULT_JITTER_BUFFER_SIZE = 8 * 1800

type JitterBufferEntry<T> = {
  groupId: number
  objectId: number
  timestamp: number
  object: T
}

/**
 * JitterBuffer is a class that implements the jitter buffer for SubgroupObjects.
 * It stores objects in a sorted order based on groupId and objectId.
 * When reordering, groupId takes precedence over objectID.
 */
export class JitterBuffer<T> {
  private buffer: JitterBufferEntry<T>[] = []
  private minDelayMs: number = DEFAULT_MIN_DELAY_MS
  private isLive = false

  constructor(private readonly maxBufferSize: number = DEFAULT_JITTER_BUFFER_SIZE) {}

  push(groupId: number, objectId: number, object: T) {
    const timestamp = performance.now()
    const entry = { groupId, objectId, timestamp, object }
  
    const pos = this.findInsertPos(groupId, objectId)
    this.buffer.splice(pos, 0, entry)
    console.log(`Arrived: G${groupId}/O${objectId}, current buffer length: ${this.buffer.length}`);
  
    // remove the oldest element if the buffer is full
    if (this.buffer.length > this.maxBufferSize) {
      console.warn('JitterBuffer is full, removing the oldest element')
      this.buffer.shift()
    }
  }
  
  /**
   * @returns the oldest object in the buffer if it is older than the minimum delay, otherwise null.
   */
  pop(): { object: T; delay: number } | null {
    if (this.buffer.length === 0) {
      this.isLive = false // Buffer is empty, so we are no longer "live"
      return null
    }
  
    // If we are not "live", we need to wait for the buffer to fill up to our minimum delay.
    if (!this.isLive) {
      const oldestFrame = this.buffer[0]
      const delayMs = performance.now() - oldestFrame.timestamp
  
      if (delayMs < this.minDelayMs) {
        // Not enough buffer yet, wait.
        return null
      } else {
        // Enough buffer, we can start playing.
        this.isLive = true
      }
    }
  
    // If we've reached here, we are "live" and there's at least one frame.
    // Pop it immediately without checking its individual delay.
    const entry = this.buffer.shift()! // We know it's not null here
    const delay = performance.now() - entry.timestamp
    console.log(`Playing: G${entry.groupId}/O${entry.objectId}, delay: ${delay.toFixed(2)}ms, current buffer length: ${this.buffer.length}`);
  
    return { object: entry.object, delay: delay }
  }
  private findInsertPos(groupId: number, objectId: number): number {
    // Most of the time, the newest object will be received, so search from the end of the buffer
    for (let i = this.buffer.length - 1; i >= 0; i--) {
      const buffer = this.buffer[i]
      if (buffer.groupId === groupId && buffer.objectId < objectId) {
        return i + 1
      }
      if (buffer.groupId < groupId) {
        return i + 1
      }
    }
    return 0
  }
}
