import { registerChatClient } from "./genie-web.js";
import { startService } from "./runtime.js";

startService(app => registerChatClient(app, "/genie"));
