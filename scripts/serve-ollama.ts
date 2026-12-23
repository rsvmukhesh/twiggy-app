import "./ollama.js";
import { startService } from "../src/runtime.js";

// Keep the standard API on 3000 available for side-by-side testing.
process.env.PORT ??= "3001";
startService();
