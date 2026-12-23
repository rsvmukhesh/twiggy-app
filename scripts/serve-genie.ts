import { startService } from "../src/runtime.js";
import { registerChatClient } from "./genie-web.js";

startService(registerChatClient);
