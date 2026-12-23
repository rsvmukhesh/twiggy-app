// Use an explicit loopback model without forwarding any hosted provider credentials.
process.env.GENIE_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions";
process.env.GENIE_MODEL = "qwen3:0.6b";
process.env.GENIE_API_KEY = "";
