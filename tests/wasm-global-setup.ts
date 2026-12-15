import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll } from 'vitest';
import { registerWasmBackend, type GptbWasmBackend } from '../src/engine/wasm-accel';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WASM_PKG_ENTRY = path.resolve(__dirname, '../rust/gptb-wasm/pkg-node/gptb_wasm.js');

beforeAll(() => {
  const req = createRequire(import.meta.url);
  const mod = req(WASM_PKG_ENTRY) as GptbWasmBackend;
  registerWasmBackend(mod);
});
