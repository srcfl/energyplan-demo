export class PlannerClient {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor() {
    this.worker = new Worker(new URL('./planner.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      const call = this.pending.get(data.id);
      if (!call) return;
      this.pending.delete(data.id); clearTimeout(call.timer);
      if (data.error) call.reject(new Error(data.error));
      else call.resolve({ ...data.result, browserElapsedMs: data.elapsedMs });
    };
    this.worker.onerror = event => this.fail(new Error(event.message || 'WebAssembly worker failed'));
  }
  request(request: unknown): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.fail(new Error('WebAssembly worker timeout. Reload the engine to retry.'));
        this.worker.terminate();
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      const wasmUrl = new URL(`${import.meta.env.BASE_URL}engine/ftw-solver-browser-wasm.wasm`, location.href).href;
      this.worker.postMessage({ id, request, wasmUrl });
    });
  }
  private fail(error: Error) {
    for (const call of this.pending.values()) { clearTimeout(call.timer); call.reject(error); }
    this.pending.clear();
  }
  dispose() { this.worker.terminate(); this.fail(new Error('Engine closed')); }
}
