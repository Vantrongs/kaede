import type { LogBuffer } from "@/composables/use-log-stream.ts";
import { GeneralSettings } from "@/constants/launcher.ts";

export function createLogSink(
  logs: Record<string, LogBuffer>, instanceId: string,
): (lines: Array<string>) => void {
  const lineLimit: number = GeneralSettings.Logs.LineLimit;
  const stored: Array<string> = [];
  let dropped = 0;

  // Overwrite the previous launch logs
  logs[instanceId] = { "list": stored, dropped };

  return (lines: Array<string>): void => {
    if (logs[instanceId]?.list !== stored) {
      return;
    }

    for (const line of lines) {
      stored.push(line);
    }

    // Keeps the newest half of logs
    if (stored.length > lineLimit) {
      const removed = stored.length - Math.ceil(lineLimit / 2);

      stored.splice(0, removed);
      dropped += removed;
    }

    logs[instanceId] = { "list": stored, dropped };
  };
}
