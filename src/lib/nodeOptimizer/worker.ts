import binaryUrl from "./optimizer.wasm?url";
import { optimizeSelection, type Request } from "./optimize";

// One worker per preview. Changing the selection or tolerance cancels the
// previous computation without blocking the editor.
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const response = await fetch(binaryUrl);
    if (!response.ok) throw new Error("Cannot load Node Optimizer");
    const result = await optimizeSelection(new Uint8Array(await response.arrayBuffer()), data);
    self.postMessage(result);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
