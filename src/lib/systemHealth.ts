export type ConnectionStatus = "online" | "offline" | "error" | "unknown";
export type SystemStatus = Record<"database" | "auth" | "functions" | "realtime", ConnectionStatus>;
export const unknownStatus: SystemStatus = { database: "unknown", auth: "unknown", functions: "unknown", realtime: "unknown" };

// A transport succeeds only when its explicit validation passes. No provider error details are exposed.
export async function checkConnection(check: () => Promise<boolean>, timeoutMs = 8000): Promise<ConnectionStatus> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const verified = await Promise.race([
      Promise.resolve().then(check),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); }),
    ]);
    return verified ? "online" : "error";
  } catch {
    return "error";
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

type Subscribe = (onStatus: (status: string) => void) => () => void;

// Wait for the real server acknowledgment, never publish a message, and always remove the channel.
export async function checkRealtime(subscribe: Subscribe, timeoutMs = 7000): Promise<boolean> {
  let cleanup: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<boolean>(resolve => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      cleanup = subscribe(status => {
        if (status === "SUBSCRIBED") resolve(true);
        else if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) resolve(false);
      });
    });
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    cleanup?.();
  }
}
