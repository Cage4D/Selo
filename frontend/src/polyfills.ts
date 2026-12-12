// Must be imported before anything from the SDK or Mesh: some of their dependencies read these globals at load time.
import { Buffer } from "buffer";
import process from "process";

const g = globalThis as unknown as { Buffer?: typeof Buffer; process?: typeof process };
g.Buffer ??= Buffer;
g.process ??= process;
