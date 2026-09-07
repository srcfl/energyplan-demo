import { WASI, File, OpenFile, ConsoleStdout } from '@bjorn3/browser_wasi_shim';

// Public protocol adapter only. The original Rust worker owns all optimisation
// and forecasting. Each invocation gets fresh memory and bounded stdin.
export async function callWasm(module: WebAssembly.Module, request: unknown): Promise<any> {
  const input = new TextEncoder().encode(`${JSON.stringify(request)}\n`);
  if (input.byteLength > 2 * 1024 * 1024) throw new Error('Request exceeds worker limit');
  const lines: string[] = [];
  const errors: string[] = [];
  const wasi = new WASI(['ftw-solver', '--time-limit=250ms'], [], [
    new OpenFile(new File(input)),
    ConsoleStdout.lineBuffered(line => lines.push(line)),
    ConsoleStdout.lineBuffered(line => errors.push(line)),
  ]);
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport });
  const code = wasi.start(instance as Parameters<WASI['start']>[0]);
  if (code !== 0 || lines.length !== 1) throw new Error(errors.join('\n') || `Worker exited ${code}`);
  const reply = JSON.parse(lines[0]);
  if (reply.ok === false) throw new Error(`${reply.error.code}: ${reply.error.message}`);
  return reply;
}
