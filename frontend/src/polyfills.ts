// Mesh's Cardano serialization reads Node's Buffer and process as globals.
import { Buffer } from "buffer";
import process from "process";

const g = globalThis as unknown as { Buffer: typeof Buffer; process: typeof process };
g.Buffer ??= Buffer;
g.process ??= process;
