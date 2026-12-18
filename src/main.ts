import { loadConfig } from "./config.js";
import { serve } from "./serve.js";

const { stop } = await serve(loadConfig());
const onSignal = (signal: string) => {
  console.log(`\n${signal}: stopping`);
  void stop().then(() => process.exit(0));
};
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));
