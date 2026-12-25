/** The daemon at the other end of the IPC channel: its process, or this one when the daemon started it. */
interface RequestPeer {
  connected?: boolean;
  send?: (message: object, handle?: undefined, options?: undefined, callback?: (error: Error | null) => void) => boolean;
  on(event: "message", listener: (value: unknown) => void): unknown;
  off(event: "message", listener: (value: unknown) => void): unknown;
}

/** Answers the daemon's requests on `channel` until closed, stopping the ones it cancels. */
export function bindDesktopRequests<Request, Result>(
  peer: RequestPeer,
  channel: string,
  handler: (request: Request, signal: AbortSignal) => Promise<Result>,
): { close(): void } {
  const active = new Map<string, AbortController>();
  const send = (message: { channel: string; id: string; result?: Result; error?: string }) => {
    if (peer.connected) peer.send?.(message, undefined, undefined, () => {});
  };
  const onMessage = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const message = value as { channel?: string; id?: unknown; request?: Request };
    if (typeof message.id !== "string") return;
    if (message.channel === `${channel}-cancel`) {
      active.get(message.id)?.abort();
      return;
    }
    if (message.channel !== `${channel}-request` || !("request" in message)) return;
    const controller = new AbortController();
    active.set(message.id, controller);
    void handler(message.request as Request, controller.signal).then(
      (result) => send({ channel: `${channel}-response`, id: message.id as string, result }),
      (cause) => send({
        channel: `${channel}-response`,
        id: message.id as string,
        error: cause instanceof Error ? cause.message : String(cause),
      }),
    ).finally(() => active.delete(message.id as string));
  };
  peer.on("message", onMessage);
  return {
    close() {
      peer.off("message", onMessage);
      for (const controller of active.values()) controller.abort();
      active.clear();
    },
  };
}
