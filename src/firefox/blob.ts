import type { FileInfo } from "../shared/protocol.js";
import { MAX_READ_BYTES } from "../shared/constants.js";
import type { AntSource } from "../shared/link.js";
import { askBackground } from "../shared/messaging.js";

/** Firefox has no extension fetch handler. Feed verified blocks to the browser's
 * blob builder in order, without retaining an array of all the blocks in JS. */
export function readBlob(source: AntSource, { size, networkId }: Pick<FileInfo, "size" | "networkId">, progress?: (loaded: number) => void): Promise<Blob> {
  let start = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (start === size) {
        controller.close();
        return;
      }
      const length = Math.min(MAX_READ_BYTES, size - start);
      const bytes = await askBackground({ type: "read", source, start, length, networkId, background: true });
      if (bytes.byteLength !== length) throw new Error(`Received ${bytes.byteLength} bytes at ${start}, expected ${length}`);
      controller.enqueue(bytes);
      start += length;
      progress?.(start);
    },
  });
  return new Response(stream).blob();
}
