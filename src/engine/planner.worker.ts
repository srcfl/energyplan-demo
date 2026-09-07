import { callWasm } from './runtime';

let module: Promise<WebAssembly.Module>;
self.onmessage = async ({ data }: MessageEvent<{ id: number; request: unknown; wasmUrl: string }>) => {
  try {
    module ??= fetch(data.wasmUrl)
      .then(async response => {
        if (!response.ok) throw new Error(`WebAssembly download failed (${response.status})`);
        return WebAssembly.compile(await response.arrayBuffer());
      }).catch(error => { module = undefined as unknown as Promise<WebAssembly.Module>; throw error; });
    const start = performance.now();
    const result = await callWasm(await module, data.request);
    self.postMessage({ id: data.id, result, elapsedMs: performance.now() - start });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
