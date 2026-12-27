import binaryUrl from "./optimizer.wasm?url";
import { optimizeNodes, type Request } from "./optimize";

// One worker per preview. Changing the selection or tolerance cancels the
// previous computation without blocking the editor.
self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const response = await fetch(binaryUrl);
    if (!response.ok) throw new Error("Cannot load Node Optimizer");
    const groups = await optimizeNodes(new Uint8Array(await response.arrayBuffer()), data);
    self.postMessage({ groups });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
