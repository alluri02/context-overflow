import { loadConfig } from "./config.js";
import { CopilotAdapter } from "./copilot.js";
import { createToolRuntime } from "./tools.js";

export async function configuredRuntime(path: string | undefined, onError: (code: string) => void) {
  const config = await loadConfig(path);
  return createToolRuntime(config, {
    onError,
    ...(config.value.copilot === undefined ? {} : { adapter: new CopilotAdapter(config.value.copilot) }),
  });
}
