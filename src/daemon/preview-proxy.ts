import type { GameTuningItem, GameTuningScalar } from "../shared/game-tuning.js";
import type { GamepadKeyMap } from "../shared/preview-input.js";
import type { PreviewPick, PreviewSketchState } from "../shared/contracts.js";
import { PLAYTEST_LINK_PANELS } from "../shared/playtest-link.js";
import { MAX_PLAYTEST_NOTE_REPORT_BYTES, playtestNoteReport, type PlaytestNoteReport } from "./playtest-notes.js";
import { AGENT_PANEL_ID } from "./agent-panels.js";
import {
  MAX_QUICK_ASK_REQUEST_BYTES,
  QuickAskError,
  quickAskReport,
  type QuickAskReply,
  type QuickAskReport,
} from "./quick-ask.js";
import {
  PREVIEW_CLIENT_QUERY,
  PREVIEW_SOURCE_QUERY,
  previewPagePath,
  type PreviewPageSource,
} from "../shared/preview-page.js";
import {
  createServer,
  request,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import {
  MAX_PREVIEW_DIAGNOSTIC_LENGTH,
  previewDiagnostic,
  type PreviewDiagnostic,
} from "../shared/preview-diagnostics.js";

const BRIDGE_PATH = "/__ohmygame_preview_bridge__.js";
/** A cover is one of the small pictures the page keeps for rewinding, as JPEG. */
const MAX_COVER_BYTES = 2 * 1024 * 1024;
/** A sketch is one picture, so its report may be far larger than any other. */
const MAX_HTML_BYTES = 2 * 1024 * 1024;

export interface PreviewProxy {
  url: string;
  close(): Promise<void>;
  reload(): void;
  /** Turns a page's next click into a pick, or stops picking there. */
  setPicking(client: string, active: boolean): void;
  /** Freezes a page's game for drawing on, attaches what is drawn, or puts the drawing away. */
  setSketching(client: string, state: PreviewSketchState): void;
  /** Asks a page for a picture of its game once it shows something, for the project's automatic cover. */
  requestCover(client: string): void;
  /** Opens or closes the fast in-game Quick Ask (F2) overlay on one preview page. */
  setQuickAsk(client: string, open: boolean): void;
  /** Sends a live message from an agent-built panel to one preview page's game. */
  sendPanelMessage(client: string, panelId: string, payload: unknown): boolean;
  /** Asks one page's game to go back to a state it reported; false when the page isn't listening. */
  restore(client: string, state: unknown): boolean;
  /** The values the person's pages of the game should use; AI tests keep what is saved. */
  setTuning(values: Record<string, GameTuningScalar>): void;
  /** The gamepad map the person's pages press keys with; AI tests get none. */
  setInputMap(map: GamepadKeyMap | undefined): void;
}

/** A separate loopback origin preserves asset paths and HMR without changing project files. */
export async function createPreviewProxy(
  targetUrl: string,
  onDiagnostic: (
    diagnostic?: PreviewDiagnostic,
    diagnostics?: PreviewDiagnostic[],
  ) => void,
  options: {
    port?: number;
    onActivity?: (id: string, active: boolean) => void;
    onNavigation?: (
      client: string,
      source: PreviewPageSource,
      path: string,
    ) => void;
    /** Whether any of the person's pages of the game listens for tuned values. */
    onTuningConnected?: (connected: boolean) => void;
    /** A page reported a pick, or that picking was cancelled. */
    onPick?: (client: string, pick?: PreviewPick) => void;
    /** A page finished sketching: its picture, or nothing when it was put away or empty. */
    /**
     * A note the person left in a page: `asked` when the editor started it, so
     * it may go to the next message; undefined when they put it away empty.
     */
    onNote?: (client: string, note: PlaytestNoteReport | undefined, asked: boolean) => void;
    /** The picture `requestCover` asked a page for, as JPEG. */
    onCover?: (client: string, picture: Buffer) => void;
    /** Answers a fast in-game Quick Ask (F2) from one of the person's preview pages. */
    onQuickAsk?: (client: string, report: QuickAskReport, signal: AbortSignal, onText?: (text: string) => void) => Promise<QuickAskReply>;
    onQuickAskWarm?: (client: string, signal: AbortSignal) => Promise<void>;
    /** A running game emitted a message to one of its agent-built panels. */
    onPanelMessage?: (client: string, panelId: string, payload: unknown) => void;
  } = {},
): Promise<PreviewProxy> {
  const target = new URL(targetUrl);
  const failures = new Map<string, PreviewDiagnostic>();
  const sockets = new Set<Socket>();
  const upstreamRequests = new Set<ReturnType<typeof request>>();
  let closed = false;
  let documentId = 0;
  let reloadRevision = 0;
  let origin = "";
  const documents = new Map<
    number,
    {
      client: string;
      source: PreviewPageSource;
      path: string;
      /** Fixed when the page opens: a page can report a new `source` itself. */
      playtest: boolean;
    }
  >();
  const clients = new Map<string, number>();
  const resources = new Map<string, number>();
  const reloadStreams = new Map<number, ServerResponse>();
  /** Clients whose page is picking. */
  const picking = new Set<string>();
  /** Clients whose page is sketching, and whether the editor asked it to finish. */
  const sketching = new Map<string, "drawing" | "finish">();
  /** Clients whose page was asked for a cover and hasn't sent one. */
  const covering = new Set<string>();
  let tuning: Record<string, GameTuningScalar> = {};
  let inputMap: GamepadKeyMap | null = null;
  /** Documents whose game listens for tuned values. */
  const tuningDocuments = new Set<number>();
  const tuningDocumentGone = (document: number) => {
    if (tuningDocuments.delete(document) && !tuningDocuments.size) options.onTuningConnected?.(false);
  };
  const closeReloadStream = (document: number) => {
    reloadStreams.get(document)?.end();
    reloadStreams.delete(document);
    tuningDocumentGone(document);
  };
  const upstreamHeaders = (incoming: IncomingMessage) => {
    const headers = { ...incoming.headers, host: target.host };
    if (headers.origin === origin) headers.origin = target.origin;
    if (headers.referer) {
      const referer = new URL(headers.referer);
      if (referer.origin === origin) {
        referer.searchParams.delete(PREVIEW_CLIENT_QUERY);
        referer.searchParams.delete(PREVIEW_SOURCE_QUERY);
        headers.referer = `${target.origin}${referer.pathname}${referer.search}`;
      }
    }
    return headers;
  };
  const publish = () => {
    const diagnostics = [...failures.values()];
    if (diagnostics.every((item) => !item.client))
      onDiagnostic(diagnostics.at(-1));
    else onDiagnostic(diagnostics.at(-1), diagnostics);
  };
  const clearDiagnostics = (document: number) => {
    const context = documents.get(document);
    if (!context || clients.get(context.client) !== document) return;
    let changed = false;
    for (const key of failures.keys())
      if (key.startsWith(`${context.client}:`)) {
        failures.delete(key);
        changed = true;
      }
    if (changed) publish();
  };
  const report = (
    document: number,
    pathname: string,
    diagnostic?: PreviewDiagnostic,
  ) => {
    const context = documents.get(document);
    if (
      closed ||
      (document > 0 && !context) ||
      (context && clients.get(context.client) !== document)
    )
      return;
    const client = context?.client ?? "default";
    const key = `${client}:${new URL(pathname, target).pathname}`;
    if (diagnostic) {
      failures.set(
        key,
        client === "default"
          ? diagnostic
          : {
              ...diagnostic,
              client,
              source: context?.source,
              path: context?.path,
            },
      );
      if (failures.size > 32) failures.delete(failures.keys().next().value!);
    } else if (!failures.delete(key)) return;
    publish();
  };
  const requestDocument = (incoming: IncomingMessage): number => {
    const url = new URL(incoming.url ?? "/", target);
    const direct = url.searchParams.get(PREVIEW_CLIENT_QUERY);
    if (direct && clients.has(direct)) return clients.get(direct)!;
    const referer = incoming.headers.referer;
    if (referer) {
      const ref = new URL(referer, target);
      const client = ref.searchParams.get(PREVIEW_CLIENT_QUERY);
      if (client && clients.has(client)) return clients.get(client)!;
      const document = resources.get(`${ref.pathname}${ref.search}`);
      if (document !== undefined) return document;
    }
    return documentId;
  };
  const server = createServer((incoming, outgoing) => {
    try {
      if (incoming.url?.split("?")[0] === BRIDGE_PATH) {
        if (
          incoming.method === "GET" &&
          new URL(incoming.url, target).searchParams.get("events") === "1"
        ) {
          const document = Number(
            new URL(incoming.url, target).searchParams.get("document"),
          );
          const context = documents.get(document);
          if (closed || !context || clients.get(context.client) !== document) {
            outgoing.writeHead(404).end();
            return;
          }
          closeReloadStream(document);
          outgoing.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-store",
            connection: "keep-alive",
          });
          outgoing.write(
            `data: ${JSON.stringify({ reload: reloadRevision, pick: picking.has(context.client), sketch: sketching.get(context.client) ?? "off", ...(context.playtest ? {} : { tuning, inputMap, cover: covering.has(context.client) }) })}\n\n`,
          );
          reloadStreams.set(document, outgoing);
          outgoing.once("close", () => {
            if (reloadStreams.get(document) === outgoing) {
              reloadStreams.delete(document);
              tuningDocumentGone(document);
            }
          });
          return;
        }
        if (incoming.method === "POST") {
          if (incoming.headers.origin !== origin) {
            incoming.resume();
            outgoing.writeHead(403).end();
            return;
          }
          const bridgeParams = new URL(incoming.url, target).searchParams;
          const document = Number(bridgeParams.get("document"));
          if (bridgeParams.get("cover") === "1") {
            void receiveCover(incoming)
              .then((picture) => {
                const context = documents.get(document);
                // Only a cover the editor asked for, like a pick.
                if (!closed && context && !context.playtest && clients.get(context.client) === document && covering.delete(context.client))
                  options.onCover?.(context.client, picture);
                outgoing.writeHead(204).end();
              })
              .catch(() => outgoing.writeHead(400).end());
            return;
          }
          if (bridgeParams.get("ask") === "1") {
            const context = documents.get(document);
            if (closed || !context || clients.get(context.client) !== document || context.playtest) {
              incoming.resume();
              outgoing.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" })
                .end(JSON.stringify({ error: "Quick Ask is unavailable on this page." }));
              return;
            }
            if (bridgeParams.get("warm") === "1") {
              incoming.resume();
              outgoing.writeHead(202, { "content-type": "application/json", "cache-control": "no-store" })
                .end(JSON.stringify({ ok: true }));
              if (options.onQuickAskWarm) {
                void options.onQuickAskWarm(context.client, AbortSignal.timeout(20_000)).catch(() => {});
              }
              return;
            }
            if (!options.onQuickAsk) {
              incoming.resume();
              outgoing.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" })
                .end(JSON.stringify({ error: "Quick Ask is not enabled." }));
              return;
            }
            const onQuickAsk = options.onQuickAsk;
            const stream = bridgeParams.get("stream") === "1" || String(incoming.headers.accept ?? "").includes("application/x-ndjson");
            const controller = new AbortController();
            outgoing.once("close", () => { if (!outgoing.writableEnded) controller.abort(); });
            void receiveQuickAskMessage(incoming)
              .then(async (report) => {
                options.onActivity?.(String(document), true);
                if (!stream) {
                  const reply = await onQuickAsk(context.client, report, controller.signal);
                  if (!outgoing.writableEnded) {
                    outgoing.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
                      .end(JSON.stringify(reply));
                  }
                  return;
                }
                outgoing.socket?.setNoDelay(true);
                outgoing.writeHead(200, {
                  "content-type": "application/x-ndjson",
                  "cache-control": "no-store",
                  "x-accel-buffering": "no",
                });
                outgoing.flushHeaders?.();
                let lastSent = "";
                const reply = await onQuickAsk(context.client, report, controller.signal, (text) => {
                  if (outgoing.writableEnded || !text || text === lastSent) return;
                  lastSent = text;
                  outgoing.write(`${JSON.stringify({ type: "delta", text })}\n`);
                });
                if (!outgoing.writableEnded) {
                  outgoing.end(`${JSON.stringify({ type: "done", reply })}\n`);
                }
              })
              .catch((error: unknown) => {
                if (outgoing.writableEnded) return;
                const status = error instanceof QuickAskError ? error.statusCode : 400;
                const message = error instanceof Error ? error.message : "Quick Ask failed.";
                if (outgoing.headersSent) {
                  outgoing.end(`${JSON.stringify({ type: "error", error: message, status })}\n`);
                  return;
                }
                outgoing.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
                  .end(JSON.stringify({ error: message }));
              });
            return;
          }
          void receiveBridgeMessage(incoming, bridgeParams.get("sketch") === "1")
            .then((message) => {
              const context = documents.get(document);
              if (message.type === "resume" && context)
                clients.set(context.client, document);
              if (
                !closed &&
                context &&
                clients.get(context.client) === document
              ) {
                options.onActivity?.(
                  String(document),
                  message.type !== "close",
                );
                if (message.type === "source" && message.source) {
                  context.source = message.source;
                  for (const diagnostic of failures.values()) {
                    if (diagnostic.client === context.client) diagnostic.source = message.source;
                  }
                  publish();
                }
                // Only a pick the editor asked for: a page can't put text in the next message by itself.
                if (message.type === "pick" && picking.delete(context.client))
                  options.onPick?.(context.client, message.pick ?? undefined);
                // A note goes to the project's notes; to the next message only when the editor asked for it,
                // like a pick. An agent's playtest page leaves none.
                if (message.type === "sketch") {
                  const asked = sketching.delete(context.client);
                  if (asked || (message.note && !context.playtest))
                    options.onNote?.(context.client, message.note ?? undefined, asked);
                }
                if (message.type === "tuning" && !context.playtest && reloadStreams.has(document) && !tuningDocuments.has(document)) {
                  tuningDocuments.add(document);
                  if (tuningDocuments.size === 1) options.onTuningConnected?.(true);
                }
                if (message.type === "panel" && message.panel && !context.playtest) {
                  options.onPanelMessage?.(context.client, message.panel.id, message.panel.payload);
                }
                if (message.type === "diagnostic") {
                  if (message.diagnostic === null) clearDiagnostics(document);
                  else if (message.diagnostic)
                    report(document, BRIDGE_PATH, message.diagnostic);
                }
                if (
                  typeof message.path === "string" &&
                  message.path.startsWith("/") &&
                  !message.path.startsWith("//") &&
                  message.path.length <= 2_000
                ) {
                  context.path = previewPagePath(message.path);
                  options.onNavigation?.(
                    context.client,
                    context.source,
                    context.path,
                  );
                }
                if (message.type === "close") {
                  clearDiagnostics(document);
                  closeReloadStream(document);
                }
              }
              outgoing
                .writeHead(200, {
                  "content-type": "application/json",
                  "cache-control": "no-store",
                })
                .end(JSON.stringify({ reload: reloadRevision }));
            })
            .catch(() => outgoing.writeHead(400).end());
          return;
        }
        outgoing.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
        });
        const document = Number(
          new URL(incoming.url!, target).searchParams.get("document") ??
            documentId,
        );
        outgoing.end(previewBridgeScript(document, documents.get(document)));
        return;
      }
      let document = requestDocument(incoming);
      const incomingUrl = new URL(incoming.url ?? "/", target);
      const requestedPath = `${incomingUrl.pathname}${incomingUrl.search}`;
      incomingUrl.searchParams.delete(PREVIEW_CLIENT_QUERY);
      incomingUrl.searchParams.delete(PREVIEW_SOURCE_QUERY);
      const upstream = request(target, {
        path: `${incomingUrl.pathname}${incomingUrl.search}`,
        method: incoming.method,
        headers: {
          ...upstreamHeaders(incoming),
          "accept-encoding": "identity",
        },
      });
      upstreamRequests.add(upstream);
      upstream.once("close", () => upstreamRequests.delete(upstream));
      incoming.once("aborted", () => upstream.destroy());
      outgoing.once("close", () => {
        if (!outgoing.writableFinished) upstream.destroy();
      });
      upstream.on("error", (error) => {
        if (closed) return;
        report(document, incoming.url ?? "/", {
          kind: "load",
          message: `The preview server could not be reached: ${error.message}`,
        });
        if (!outgoing.headersSent)
          outgoing.writeHead(502, { "content-type": "text/plain" });
        outgoing.end("The preview server could not be reached.");
      });
      upstream.on("response", (response) => {
        response.on("error", () => outgoing.destroy());
        const status = response.statusCode ?? 502;
        const contentType = String(response.headers["content-type"] ?? "");
        const destination = incoming.headers["sec-fetch-dest"];
        if (response.headers.location) {
          try {
            const redirect = new URL(response.headers.location, target);
            if (redirect.origin === target.origin) {
              if (
                !destination ||
                destination === "document" ||
                destination === "iframe"
              ) {
                const client = incomingUrlClient(
                  incoming.url,
                  incoming.headers.referer,
                  target,
                );
                if (client) {
                  redirect.searchParams.set(PREVIEW_CLIENT_QUERY, client);
                  redirect.searchParams.set(
                    PREVIEW_SOURCE_QUERY,
                    new URL(incoming.url ?? "/", target).searchParams.get(
                      PREVIEW_SOURCE_QUERY,
                    ) ??
                      documents.get(document)?.source ??
                      "external",
                  );
                }
              }
              response.headers.location = `${origin}${redirect.pathname}${redirect.search}${redirect.hash}`;
            }
          } catch {
            /* Preserve invalid redirects as project responses. */
          }
        }
        const moduleRequest =
          destination === "script" ||
          /\.(?:[cm]?[jt]sx?|css)(?:\?|$)/i.test(incoming.url ?? "");
        if (
          !moduleRequest &&
          incoming.method === "GET" &&
          contentType.includes("text/html") &&
          (!destination ||
            destination === "document" ||
            destination === "iframe")
        ) {
          const previous = documents.get(document);
          const client =
            incomingUrlClient(incoming.url, incoming.headers.referer, target) ??
            previous?.client ??
            "default";
          const querySource = new URL(
            incoming.url ?? "/",
            target,
          ).searchParams.get(PREVIEW_SOURCE_QUERY);
          const source: PreviewPageSource =
            querySource === "editor" ||
            querySource === "player" ||
            querySource === "playtest" ||
            querySource === "external"
              ? querySource
              : (previous?.source ?? "external");
          const old = clients.get(client);
          if (old !== undefined) {
            clearDiagnostics(old);
            closeReloadStream(old);
            options.onActivity?.(String(old), false);
          }
          document = ++documentId;
          documents.set(document, {
            client,
            source,
            path: previewPagePath(incoming.url ?? "/"),
            playtest: querySource === "playtest" || (previous?.client === client && previous.playtest),
          });
          clients.set(client, document);
          options.onActivity?.(String(document), true);
          while (documents.size > 64) {
            const oldest = documents.keys().next().value!;
            const oldContext = documents.get(oldest)!;
            clearDiagnostics(oldest);
            closeReloadStream(oldest);
            if (clients.get(oldContext.client) === oldest)
              clients.delete(oldContext.client);
            options.onActivity?.(String(oldest), false);
            documents.delete(oldest);
          }
        }
        resources.set(requestedPath, document);
        if (resources.size > 512)
          resources.delete(resources.keys().next().value!);
        const html =
          contentType.includes("text/html") &&
          incoming.method !== "HEAD" &&
          !response.headers["content-encoding"];
        const failedModule = status >= 500 && (html || moduleRequest);
        if (!html && !failedModule) {
          if (status < 400) report(document, incoming.url ?? "/");
          outgoing.writeHead(status, response.headers);
          response.pipe(outgoing);
          return;
        }
        void relayBuffered(
          incoming,
          outgoing,
          response,
          html,
          failedModule,
          document,
          (diagnostic) => report(document, incoming.url ?? "/", diagnostic),
          // HTML a page fetches, such as a story's Scene, is part of that page, not one of its own.
          destination === "empty",
        ).catch((error) => {
          report(document, incoming.url ?? "/", {
            kind: "load",
            message: `The preview response failed: ${error.message}`,
          });
          outgoing.destroy();
        });
      });
      incoming.pipe(upstream);
    } catch {
      incoming.resume();
      outgoing.writeHead(400).end("Invalid preview request.");
    }
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  // Vite and other development servers retain their own WebSocket protocols.
  server.on("upgrade", (incoming, socket, head) => {
    try {
      const upstream = request(target, {
        path: incoming.url,
        headers: upstreamHeaders(incoming),
      });
      upstreamRequests.add(upstream);
      upstream.once("close", () => upstreamRequests.delete(upstream));
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
      socket.once("close", () => upstream.destroy());
      upstream.on("response", () => socket.destroy());
      upstream.on("upgrade", (response, upstreamSocket, upstreamHead) => {
        sockets.add(upstreamSocket);
        upstreamSocket.once("close", () => {
          sockets.delete(upstreamSocket);
          socket.destroy();
        });
        upstreamSocket.on("error", () => socket.destroy());
        socket.once("close", () => upstreamSocket.destroy());
        socket.write(
          `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n${Object.entries(
            response.headers,
          )
            .flatMap(([name, values]) =>
              (Array.isArray(values) ? values : [values]).map(
                (value) => `${name}: ${value}\r\n`,
              ),
            )
            .join("")}\r\n`,
        );
        if (head.length) upstreamSocket.write(head);
        if (upstreamHead.length) socket.write(upstreamHead);
        socket.pipe(upstreamSocket).pipe(socket);
      });
      upstream.end();
    } catch {
      socket.destroy();
    }
  });
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      const fail = (cause: Error) => {
        server.removeListener("listening", ready);
        reject(cause);
      };
      const ready = () => {
        server.removeListener("error", fail);
        resolve();
      };
      server.once("error", fail);
      server.once("listening", ready);
      server.listen(port, "127.0.0.1");
    });
  try {
    await listen(options.port ?? 0);
  } catch (cause) {
    if (!options.port || (cause as NodeJS.ErrnoException).code !== "EADDRINUSE")
      throw cause;
    await listen(0);
  }
  // Consume subsequent errors too; a proxy failure must never kill the daemon.
  server.on("error", (error) => {
    if (!closed) onDiagnostic({ kind: "load", message: error.message });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not allocate preview proxy port");
  origin = `http://127.0.0.1:${address.port}`;
  return {
    url: origin,
    setPicking: (client, active) => {
      if (active) picking.add(client);
      else picking.delete(client);
      const document = clients.get(client);
      const stream = document === undefined ? undefined : reloadStreams.get(document);
      stream?.write(`data: ${JSON.stringify({ reload: reloadRevision, pick: active })}\n\n`);
    },
    restore: (client, state) => {
      const document = clients.get(client);
      const stream = document === undefined || documents.get(document)?.playtest ? undefined : reloadStreams.get(document);
      if (!stream) return false;
      stream.write(`data: ${JSON.stringify({ reload: reloadRevision, restore: state })}\n\n`);
      return true;
    },
    setSketching: (client, state) => {
      // A note for the notes alone, as if F1 was pressed in the page: nothing waits for it here.
      if (state === "note" || state === "off") sketching.delete(client);
      else if (state === "drawing" || sketching.has(client)) sketching.set(client, state);
      else return;
      const document = clients.get(client);
      const stream = document === undefined ? undefined : reloadStreams.get(document);
      stream?.write(`data: ${JSON.stringify({ reload: reloadRevision, sketch: state })}\n\n`);
    },
    requestCover: (client) => {
      const document = clients.get(client);
      if (document !== undefined && documents.get(document)?.playtest) return;
      // A page that isn't listening yet hears of it when it connects.
      covering.add(client);
      const stream = document === undefined ? undefined : reloadStreams.get(document);
      stream?.write(`data: ${JSON.stringify({ reload: reloadRevision, cover: true })}\n\n`);
    },
    setQuickAsk: (client, open) => {
      const document = clients.get(client);
      const stream = document === undefined || documents.get(document)?.playtest ? undefined : reloadStreams.get(document);
      stream?.write(`data: ${JSON.stringify({ reload: reloadRevision, quickAsk: open })}\n\n`);
    },
    sendPanelMessage: (client, panelId, payload) => {
      if (!AGENT_PANEL_ID.test(panelId)) return false;
      const document = clients.get(client);
      const stream = document === undefined || documents.get(document)?.playtest ? undefined : reloadStreams.get(document);
      if (!stream) return false;
      stream.write(`data: ${JSON.stringify({ reload: reloadRevision, panel: { id: panelId, payload } })}\n\n`);
      return true;
    },
    setTuning: (values) => {
      if (JSON.stringify(values) === JSON.stringify(tuning)) return;
      tuning = values;
      for (const [document, stream] of reloadStreams)
        if (!documents.get(document)?.playtest)
          stream.write(`data: ${JSON.stringify({ reload: reloadRevision, tuning })}\n\n`);
    },
    setInputMap: (map) => {
      const next = map ?? null;
      if (JSON.stringify(next) === JSON.stringify(inputMap)) return;
      inputMap = next;
      for (const [document, stream] of reloadStreams)
        if (!documents.get(document)?.playtest)
          stream.write(`data: ${JSON.stringify({ reload: reloadRevision, inputMap })}\n\n`);
    },
    reload: () => {
      reloadRevision += 1;
      for (const stream of reloadStreams.values())
        stream.write(`data: ${JSON.stringify({ reload: reloadRevision })}\n\n`);
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const document of reloadStreams.keys()) closeReloadStream(document);
      for (const document of documents.keys())
        options.onActivity?.(String(document), false);
      for (const upstream of upstreamRequests) upstream.destroy();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function relayBuffered(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  response: IncomingMessage,
  html: boolean,
  failedModule: boolean,
  document: number,
  report: (diagnostic?: PreviewDiagnostic) => void,
  fragment = false,
): Promise<void> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    chunks.push(buffer);
    if (size > MAX_HTML_BYTES) {
      // Large pages keep streaming and retain their original representation.
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      for (const buffered of chunks) outgoing.write(buffered);
      for await (const remaining of response) outgoing.write(remaining);
      outgoing.end();
      return;
    }
  }
  const bytes = Buffer.concat(chunks);
  let body = bytes.toString("utf8");
  if (failedModule)
    report({
      kind: "compile",
      message: compilationMessage(body, incoming.url ?? "/"),
    });
  else if ((response.statusCode ?? 502) < 400) report();
  const headers = { ...response.headers };
  if (html && !fragment) {
    const nonce = body.match(/<script[^>]+nonce=("[^"]*"|'[^']*')/i)?.[1];
    const bridge = `<script ${nonce ? `nonce=${nonce} ` : ""}src="${BRIDGE_PATH}?document=${document}"></script>`;
    body = /<head(?:\s[^>]*)?>/i.test(body)
      ? body.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${bridge}`)
      : `${bridge}${body}`;
    delete headers["content-length"];
    delete headers.etag;
    headers["cache-control"] = "no-store";
  }
  outgoing.writeHead(response.statusCode ?? 502, headers);
  outgoing.end(html ? body : bytes);
}

function compilationMessage(body: string, pathname: string): string {
  // Vite serializes the original diagnostic into its error page.
  const serialized = body.match(/\bconst error = (\{[^\r\n]+\})/);
  try {
    const error = JSON.parse(serialized?.[1] ?? body) as {
      message?: string;
      frame?: string;
      stack?: string;
    };
    if (typeof error.message === "string")
      return [error.message, error.frame]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, MAX_PREVIEW_DIAGNOSTIC_LENGTH);
  } catch {}
  return `The preview could not compile ${pathname}. Check the preview's error details and project code.`;
}

async function receiveQuickAskMessage(incoming: IncomingMessage): Promise<QuickAskReport> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += chunk.length;
    if (size > MAX_QUICK_ASK_REQUEST_BYTES) throw new QuickAskError("Quick Ask request is too large.", 413);
    chunks.push(Buffer.from(chunk));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new QuickAskError("Invalid Quick Ask payload.", 400);
  }
  const report = quickAskReport(parsed);
  if (!report) throw new QuickAskError("Enter a question for Quick Ask.", 400);
  return report;
}

async function receiveCover(incoming: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += chunk.length;
    if (size > MAX_COVER_BYTES) throw new Error("Preview cover is too large");
    chunks.push(Buffer.from(chunk));
  }
  const picture = Buffer.concat(chunks);
  if (picture[0] !== 0xff || picture[1] !== 0xd8) throw new Error("Invalid preview cover");
  return picture;
}

type BridgeMessage = {
  type: "heartbeat" | "resume" | "navigation" | "close" | "diagnostic" | "source" | "pick" | "tuning" | "sketch" | "panel";
  source?: "editor" | "player";
  path?: string;
  diagnostic?: PreviewDiagnostic | null;
  pick?: PreviewPick | null;
  note?: PlaytestNoteReport | null;
  panel?: { id: string; payload: unknown };
};
async function receiveBridgeMessage(
  incoming: IncomingMessage,
  sketch = false,
): Promise<BridgeMessage> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming) {
    size += chunk.length;
    if (size > (sketch ? MAX_PLAYTEST_NOTE_REPORT_BYTES : MAX_PREVIEW_DIAGNOSTIC_LENGTH * 6 + 34_000))
      throw new Error("Preview report is too large");
    chunks.push(Buffer.from(chunk));
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (
    !value ||
    !["heartbeat", "resume", "navigation", "close", "diagnostic", "source", "pick", "tuning", "sketch", "panel"].includes(
      value.type,
    ) || (value.type === "sketch") !== sketch
  )
    throw new Error("Invalid preview message");
  const pick = value.type === "pick" ? previewPick(value.pick, value.path) : undefined;
  if (value.type === "pick" && pick === undefined) throw new Error("Invalid preview pick");
  const note = value.type === "sketch" ? playtestNoteReport(value.sketch, value.path) : undefined;
  if (value.type === "sketch" && note === undefined) throw new Error("Invalid preview note");
  let panel: { id: string; payload: unknown } | undefined;
  if (value.type === "panel") {
    const raw = value.panel as Record<string, unknown> | undefined;
    if (!raw || typeof raw.id !== "string" || !AGENT_PANEL_ID.test(raw.id)) throw new Error("Invalid panel message");
    const serialized = JSON.stringify(raw.payload ?? null);
    if (!serialized || Buffer.byteLength(serialized) > 32 * 1024) throw new Error("Panel payload too large");
    panel = { id: raw.id, payload: JSON.parse(serialized) };
  }
  if (value.type === "source" && value.source !== "editor" && value.source !== "player") throw new Error("Invalid preview source");
  const diagnostic =
    value.diagnostic === null ? null : previewDiagnostic(value.diagnostic);
  if (value.diagnostic !== undefined && diagnostic === undefined)
    throw new Error("Invalid preview diagnostic");
  return {
    type: value.type,
    source: value.type === "source" ? value.source : undefined,
    path:
      typeof value.path === "string" ? value.path.slice(0, 2_000) : undefined,
    diagnostic,
    ...(pick !== undefined ? { pick } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(panel !== undefined ? { panel } : {}),
  };
}

/** A pick as the bridge sent it, bounded; null when picking was cancelled. */
function previewPick(value: unknown, path: unknown): PreviewPick | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const box = item.box as Record<string, unknown> | undefined;
  const number = (field: unknown) => typeof field === "number" && Number.isFinite(field) ? Math.round(field) : undefined;
  const x = number(box?.x), y = number(box?.y), width = number(box?.width), height = number(box?.height);
  if (typeof item.tag !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(item.tag) || typeof item.selector !== "string" || !item.selector
    || x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  const text = typeof item.text === "string" ? item.text.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return {
    tag: item.tag,
    ...(text ? { text } : {}),
    selector: item.selector.slice(0, 500),
    box: { x, y, width, height },
    path: typeof path === "string" ? previewPagePath(path.slice(0, 2_000)) : "/",
  };
}

function incomingUrlClient(
  value: string | undefined,
  referer: string | undefined,
  base: URL,
): string | undefined {
  const client =
    new URL(value ?? "/", base).searchParams.get(PREVIEW_CLIENT_QUERY) ??
    (referer
      ? new URL(referer, base).searchParams.get(PREVIEW_CLIENT_QUERY)
      : undefined);
  return client && /^[a-zA-Z0-9-]{1,100}$/.test(client) ? client : undefined;
}

export function previewBridgeScript(
  documentId: number,
  context?: { client: string; source: PreviewPageSource },
  /** Set in a game shared by a playtest link: no editor is behind it, and notes go to the link's inbox. */
  friend?: {
    notes: string;
    /** The link's own folder, which the panels that came with it sit in. */
    root?: string;
    build?: string;
    /** False: no Feedback button and no F1, only the game and what came with it. */
    feedback?: false;
    question?: string;
    /** The saved values the friend may change, in their browser only. */
    tuning?: GameTuningItem[];
    panels?: { id: string; title: string }[];
  },
): string {
  return `
(() => {
const limit = ${MAX_PREVIEW_DIAGNOSTIC_LENGTH};
const endpoint = ${JSON.stringify(`${BRIDGE_PATH}?document=${documentId}`)};
const context = ${JSON.stringify(context ?? { client: "default", source: "external" })};
const friend = ${JSON.stringify(friend ?? null)};
let pending = Promise.resolve();
let revision;
const path = () => {
  const url = new URL(location.href);
  url.searchParams.delete(${JSON.stringify(PREVIEW_CLIENT_QUERY)});
  url.searchParams.delete(${JSON.stringify(PREVIEW_SOURCE_QUERY)});
  url.searchParams.delete('ohmygamePlaytest');
  return url.pathname + url.search + url.hash;
};
// A shared game tells nobody what its player does: only a note the player sends leaves the page,
// with the game's last errors, and it goes to the link's inbox.
const friendErrors = [];
const FRIEND_NAME_KEY = 'ohmygame:playtest-name';
const friendName = () => { try { return (localStorage.getItem(FRIEND_NAME_KEY) || '').slice(0, 40); } catch { return ''; } };
const friendSend = (message) => {
  if (message.type === 'diagnostic') {
    if (message.diagnostic === null) friendErrors.length = 0;
    else if (message.diagnostic) { friendErrors.push(message.diagnostic); if (friendErrors.length > 10) friendErrors.shift(); }
  }
  if (message.type !== 'sketch' || !message.sketch) return Promise.resolve();
  const body = JSON.stringify({ ...message.sketch, path: path(), tuning: friendTuned(), from: { name: friendName(), build: friend.build, question: friend.question }, diagnostics: friendErrors.slice() });
  const post = () => fetch(new URL(friend.notes, location.href), { method: 'POST', headers: { 'content-type': 'application/json' }, body }).then((response) => {
    if (!response.ok) throw new Error(String(response.status));
  });
  // Once more after a moment: a phone's connection comes and goes.
  return post().catch(() => new Promise((resolve) => setTimeout(resolve, 3000)).then(post))
    .then(() => noteToast(NOTE_LABELS.sent), () => noteToast(NOTE_LABELS.sendFailed, 4000));
};
const send = (message, url = endpoint) => {
  if (friend) return friendSend(message);
  pending = pending.then(async () => {
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...message, path: path() }) });
    if (!response.ok) return;
    const state = await response.json();
    if (revision !== undefined && revision !== state.reload) reloadKeepingPlace();
    revision = state.reload;
  }).catch(() => {});
  return pending;
};
const preserveContext = (url) => {
  const next = new URL(url || location.href, location.href);
  if (context.client !== 'default' && next.origin === location.origin) {
    next.searchParams.set(${JSON.stringify(PREVIEW_CLIENT_QUERY)}, context.client);
    next.searchParams.set(${JSON.stringify(PREVIEW_SOURCE_QUERY)}, context.source);
  }
  return next.href;
};
const replaceState = history.replaceState.bind(history);
for (const method of ['pushState', 'replaceState']) {
  const original = history[method];
  history[method] = function(state, unused, url) {
    const result = original.call(this, state, unused, preserveContext(url));
    send({ type: 'navigation' });
    return result;
  };
}
history.replaceState(history.state, '', preserveContext(location.href));
window.addEventListener('ohmygame:preview-source', (event) => {
  if (!['editor', 'player'].includes(event.detail) || context.source === event.detail) return;
  context.source = event.detail;
  replaceState(history.state, '', preserveContext(location.href));
  send({ type: 'source', source: context.source });
});
window.addEventListener('popstate', () => send({ type: 'navigation' }));
window.addEventListener('hashchange', () => send({ type: 'navigation' }));
window.addEventListener('pageshow', () => { void send({ type: 'resume' }).then(connectReload); });
if (!friend) {
  window.addEventListener('pagehide', () => navigator.sendBeacon(endpoint, JSON.stringify({ type: 'close' })));
  setInterval(() => send({ type: 'heartbeat' }), 20_000);
  send({ type: 'heartbeat' });
}
// Picking: the next click names an element for the agent instead of reaching the game.
let picking = false;
let outline;
const pickTarget = (event) => {
  const target = event.composedPath ? event.composedPath()[0] : event.target;
  return target instanceof Element && target !== document.documentElement && target !== document.body ? target : undefined;
};
const selectorOf = (element) => {
  const parts = [];
  for (let node = element; node && node !== document.documentElement && parts.length < 5; node = node.parentElement) {
    if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
    let part = node.tagName.toLowerCase();
    const classes = [...node.classList].slice(0, 2);
    if (classes.length) part += classes.map((name) => '.' + CSS.escape(name)).join('');
    const siblings = node.parentElement ? [...node.parentElement.children].filter((child) => child.tagName === node.tagName) : [];
    if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
    parts.unshift(part);
  }
  return parts.join(' > ');
};
const describe = (element) => {
  const bounds = element.getBoundingClientRect();
  const label = element.getAttribute('aria-label') || element.getAttribute('alt') || element.getAttribute('title') || element.textContent || '';
  return { tag: element.tagName.toLowerCase(), text: label.replace(/\\s+/g, ' ').trim().slice(0, 120), selector: selectorOf(element), box: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } };
};
const showOutline = (element) => {
  if (!outline) {
    outline = document.createElement('div');
    outline.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #7c8cff;border-radius:3px;background:rgba(124,140,255,.12);transition:all 60ms ease-out';
  }
  if (!element) { outline.remove(); return; }
  const bounds = element.getBoundingClientRect();
  Object.assign(outline.style, { left: bounds.x - 2 + 'px', top: bounds.y - 2 + 'px', width: bounds.width + 4 + 'px', height: bounds.height + 4 + 'px' });
  if (!outline.isConnected) document.documentElement.append(outline);
};
const swallow = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
const onPickOver = (event) => showOutline(pickTarget(event));
const onPickClick = (event) => {
  swallow(event);
  const target = pickTarget(event);
  setPicking(false);
  send({ type: 'pick', pick: target ? describe(target) : null });
};
const onPickKey = (event) => {
  if (event.key !== 'Escape') return;
  swallow(event);
  setPicking(false);
  send({ type: 'pick', pick: null });
};
const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'contextmenu'];
const setPicking = (active) => {
  if (active === picking) return;
  picking = active;
  const method = active ? 'addEventListener' : 'removeEventListener';
  window[method]('pointermove', onPickOver, true);
  window[method]('click', onPickClick, true);
  window[method]('keydown', onPickKey, true);
  for (const type of blocked) window[method](type, swallow, true);
  document.documentElement.style.cursor = active ? 'crosshair' : '';
  if (!active) showOutline(undefined);
};
// Notes: the game holds its last frame while the person writes and draws on it.
// Frames the game asks for wait until the note is kept or put away.
const nativeFrame = window.requestAnimationFrame.bind(window);
const nativeCancelFrame = window.cancelAnimationFrame.bind(window);
let frozen = false;
const heldFrames = new Map();
// A game can draw in several loops, and its picture is whole only after the last of a frame's callbacks.
const askedFrames = new Set();
let frameTime, frameLast;
window.requestAnimationFrame = function (callback) {
  const id = nativeFrame((time) => {
    if (time !== frameTime) {
      frameTime = time;
      frameLast = Math.max(...askedFrames);
    }
    askedFrames.delete(id);
    if (frozen) heldFrames.set(id, callback);
    else {
      callback(time);
      if (id === frameLast) recordRewind();
    }
  });
  askedFrames.add(id);
  return id;
};
window.cancelAnimationFrame = function (id) {
  heldFrames.delete(id);
  askedFrames.delete(id);
  nativeCancelFrame(id);
};
const SKETCH_COLOR = '#ff2d55';
const SKETCH_MAX_SIDE = 1600;
const NOTE_LABELS = /^zh/i.test(navigator.language || '') ? {
  pen: '画笔', arrow: '箭头', box: '方框', undo: '撤销', placeholder: '哪里不对劲，或者一个想法……', save: '保存笔记', attach: '附加到对话',
  hint: '回车保存笔记，游戏继续 · 1 画笔 · 2 箭头 · 3 方框 · Z 撤销 · Esc 取消', hintAsked: '回车把它附加到对话 · 1 画笔 · 2 箭头 · 3 方框 · Z 撤销 · Esc 取消',
  saved: '笔记已保存', attached: '已附加到对话', rewind: '回放', now: '现在',
  rewindHint: '← → 回放最后几秒', playFrom: '从这里继续玩', restored: '回到了刚才的位置',
  cantRestore: '这个游戏还不能回到某个时刻', restoreFailed: '没能回到那个时刻',
} : {
  pen: 'Pen', arrow: 'Arrow', box: 'Box', undo: 'Undo', placeholder: 'What feels off, or an idea…', save: 'Save note', attach: 'Attach to chat',
  hint: 'Enter saves the note and the game goes on · 1 pen · 2 arrow · 3 box · Z undo · Esc cancels', hintAsked: 'Enter attaches it to the chat · 1 pen · 2 arrow · 3 box · Z undo · Esc cancels',
  saved: 'Note saved', attached: 'Attached to the chat', rewind: 'Rewind', now: 'Now',
  rewindHint: '← → rewinds the last seconds', playFrom: 'Play from here', restored: 'Back where you were',
  cantRestore: "This game can't go back to a moment yet", restoreFailed: "Couldn't go back to that moment",
};
// What a friend reads in a shared game: the note goes to the game's maker, and nothing needs a keyboard.
if (friend) Object.assign(NOTE_LABELS, /^zh/i.test(navigator.language || '') ? {
  save: '发送', hint: '在画面上画一画，写一句话，然后发给作者。', saved: '发送中……', sent: '已发送，谢谢！', sendFailed: '没能发送，请检查网络后再试',
  name: '你的名字（可不填）', leave: '留言', rewindHint: '拖动滑块可以回到几秒前', invite: '想说点什么？随时点右上角的"留言"。',
  tools: '工具', tune: '调参', close: '关闭', reset: '恢复作者的数值', asks: '作者想问：', answer: '点"留言"回答。',
} : {
  save: 'Send', hint: 'Draw on the picture, write a line, and send it to the maker.', saved: 'Sending…', sent: 'Sent. Thank you!', sendFailed: "Couldn't send. Check your connection and try again.",
  name: 'Your name (optional)', leave: 'Feedback', rewindHint: 'Rewind goes back a few seconds.', invite: 'Something to say about the game? Tap Feedback at any time.',
  tools: 'Tools', tune: 'Tune', close: 'Close', reset: "Back to the maker's values", asks: 'The maker asks: ', answer: 'Tap Feedback to answer.',
});
// Rewind: the last seconds of the game, a few frames a second, so a note can go back to the
// moment it is about. Copied right after the game's own frame, like the freeze, and into a
// few canvases that are reused, so recording costs one small copy now and then.
const REWIND_SECONDS = 4;
const REWIND_INTERVAL = 125;
const REWIND_MAX_SIDE = 720;
const REWIND_STATE_INTERVAL = 500;
const rewindFrames = [];
let rewindDue = 0;
let rewindStateDue = 0;
const recordRewind = () => {
  const now = performance.now();
  if (sketch || frozen || document.hidden || now < rewindDue || context.source === 'playtest') return;
  rewindDue = now + REWIND_INTERVAL;
  const canvases = [...document.querySelectorAll('canvas')].filter((canvas) => canvas.width && canvas.height);
  if (!canvases.length) return;
  const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
  const scale = Math.min(1, REWIND_MAX_SIDE / Math.max(width, height));
  const reused = rewindFrames.length && (rewindFrames.length >= 48 || now - rewindFrames[0].t > REWIND_SECONDS * 1000) ? rewindFrames.shift() : undefined;
  const frame = reused?.frame || document.createElement('canvas');
  frame.width = Math.max(1, Math.round(width * scale));
  frame.height = Math.max(1, Math.round(height * scale));
  const draw = frame.getContext('2d');
  draw.fillStyle = '#000';
  draw.fillRect(0, 0, frame.width, frame.height);
  for (const canvas of canvases) {
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) continue;
    try { draw.drawImage(canvas, bounds.x * scale, bounds.y * scale, bounds.width * scale, bounds.height * scale); } catch {}
  }
  const entry = { t: now, frame, scale };
  // The game's state, when it tells it, a couple of times a second: reading it may cost the game something.
  if (now >= rewindStateDue) {
    rewindStateDue = now + REWIND_STATE_INTERVAL;
    const state = gameState();
    if (state !== undefined) entry.state = state;
  }
  rewindFrames.push(entry);
};
// The project's automatic cover, where no desktop window can take it: the newest of those frames,
// once the game shows something and has had a moment to load and fade in. A game that starts on a
// page of HTML has no such frame until the person plays, so this waits as long as the page is open.
const COVER_SETTLE = 4;
let coverTimer;
const showsSomething = (picture) => {
  const small = document.createElement('canvas');
  small.width = 16;
  small.height = 9;
  const context = small.getContext('2d');
  context.drawImage(picture, 0, 0, 16, 9);
  const { data } = context.getImageData(0, 0, 16, 9);
  for (let channel = 0; channel < 3; channel += 1) {
    let low = 255, high = 0;
    for (let index = channel; index < data.length; index += 4) {
      low = Math.min(low, data[index]);
      high = Math.max(high, data[index]);
    }
    if (high - low >= 24) return true;
  }
  return false;
};
const sendCover = () => {
  clearInterval(coverTimer);
  let shown = 0;
  coverTimer = setInterval(() => {
    try {
      const picture = rewindFrames[rewindFrames.length - 1]?.frame;
      shown = picture && showsSomething(picture) ? shown + 1 : 0;
      if (shown <= COVER_SETTLE) return;
      clearInterval(coverTimer);
      picture.toBlob((blob) => { if (blob) fetch(endpoint + '&cover=1', { method: 'POST', body: blob }).catch(() => {}); }, 'image/jpeg', 0.9);
    } catch {
      // A canvas with another site's pictures can't be read.
      clearInterval(coverTimer);
    }
  }, 1000);
};
let sketch;
let quickAsk;
const sketchPoint = (event) => [event.clientX, event.clientY];
// The last seconds of input, so a note says what the person was doing.
const INPUT_WINDOW = 10_000;
const inputLog = [];
const logInput = (event) => {
  if (sketch || quickAsk || !event.isTrusted || event.code === 'F1' || event.code === 'F2' || (event.type.startsWith('key') && event.repeat)) return;
  const entry = { t: performance.now(), type: event.type };
  if (event.type.startsWith('key')) entry.code = event.code;
  else Object.assign(entry, { button: event.button, x: event.clientX / Math.max(1, innerWidth), y: event.clientY / Math.max(1, innerHeight) });
  inputLog.push(entry);
  while (inputLog.length > 400 || entry.t - inputLog[0].t > INPUT_WINDOW) inputLog.shift();
};
for (const type of ['keydown', 'keyup', 'pointerdown', 'pointerup']) window.addEventListener(type, logInput, { capture: true, passive: true });
// What the game says about itself, when it defines window.__OHMYGAME_STATE__.
const gameState = () => {
  try {
    const read = window.__OHMYGAME_STATE__;
    if (typeof read !== 'function') return undefined;
    const json = JSON.stringify(read());
    return json && json.length <= 32_000 ? JSON.parse(json) : undefined;
  } catch { return undefined; }
};
// The game's canvases as they are on screen. A WebGL canvas is only readable in the frame it was drawn in.
const captureFrame = () => {
  const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
  const scale = Math.min(devicePixelRatio || 1, SKETCH_MAX_SIDE / Math.max(width, height));
  const frame = document.createElement('canvas');
  frame.width = Math.max(1, Math.round(width * scale));
  frame.height = Math.max(1, Math.round(height * scale));
  const context = frame.getContext('2d');
  context.fillStyle = getComputedStyle(document.body || document.documentElement).backgroundColor || '#000';
  if (context.fillStyle === 'rgba(0, 0, 0, 0)') context.fillStyle = '#000';
  context.fillRect(0, 0, frame.width, frame.height);
  for (const canvas of document.querySelectorAll('canvas')) {
    if (canvas === sketch?.layer) continue;
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1 || !canvas.width || !canvas.height) continue;
    try { context.drawImage(canvas, bounds.x * scale, bounds.y * scale, bounds.width * scale, bounds.height * scale); } catch {}
  }
  return { frame, scale };
};
const drawStroke = (context, stroke, scale) => {
  const points = stroke.points.map(([x, y]) => [x * scale, y * scale]);
  if (!points.length) return;
  const [start, end] = [points[0], points[points.length - 1]];
  const trace = () => {
    context.beginPath();
    if (stroke.tool === 'box') context.rect(start[0], start[1], end[0] - start[0], end[1] - start[1]);
    else if (stroke.tool === 'arrow') {
      const angle = Math.atan2(end[1] - start[1], end[0] - start[0]);
      const head = 16 * scale;
      context.moveTo(start[0], start[1]);
      context.lineTo(end[0], end[1]);
      context.moveTo(end[0] - head * Math.cos(angle - 0.45), end[1] - head * Math.sin(angle - 0.45));
      context.lineTo(end[0], end[1]);
      context.lineTo(end[0] - head * Math.cos(angle + 0.45), end[1] - head * Math.sin(angle + 0.45));
    } else {
      context.moveTo(start[0], start[1]);
      for (const point of points.slice(1)) context.lineTo(point[0], point[1]);
      if (points.length === 1) context.lineTo(start[0] + 0.1, start[1]);
    }
  };
  context.lineCap = 'round';
  context.lineJoin = 'round';
  // A dark edge keeps the line readable on any game.
  trace();
  context.strokeStyle = 'rgba(0, 0, 0, .55)';
  context.lineWidth = 7 * scale;
  context.stroke();
  trace();
  context.strokeStyle = SKETCH_COLOR;
  context.lineWidth = 4 * scale;
  context.stroke();
};
const paintSketch = () => {
  if (!sketch) return;
  const ratio = devicePixelRatio || 1;
  const { layer } = sketch;
  if (layer.width !== Math.round(innerWidth * ratio) || layer.height !== Math.round(innerHeight * ratio)) {
    layer.width = Math.round(innerWidth * ratio);
    layer.height = Math.round(innerHeight * ratio);
  }
  const context = layer.getContext('2d');
  context.clearRect(0, 0, layer.width, layer.height);
  for (const stroke of sketch.strokes) drawStroke(context, stroke, ratio);
  if (sketch.stroke) drawStroke(context, sketch.stroke, ratio);
};
const SKETCH_TOOLS = { Digit1: 'pen', Digit2: 'arrow', Digit3: 'box' };
const setSketchTool = (tool) => { if (sketch) { sketch.tool = tool; sketch.card.update(); } };
const undoSketch = () => { if (sketch) { sketch.strokes.pop(); paintSketch(); } };
// On a touch screen, focusing the text brings up the keyboard over the picture, so a friend's note waits for a tap.
const touchFriend = !!friend && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const focusNote = () => { if (touchFriend) return; try { sketch?.card.text.focus({ preventScroll: true }); } catch {} };
// The note's card sits in its own shadow root, so the game's styles don't reach it
// and what happens in it stops there instead of reaching the game.
const CARD_STYLE = ':host{all:initial;cursor:auto}.card{box-sizing:border-box;width:100%;padding:10px;border-radius:12px;background:rgba(20,20,24,.92);color:#f4f4f5;font:13px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.14)}'
  + '.row{display:flex;gap:6px;align-items:center;margin-bottom:8px}.grow{flex:1}'
  + 'button{all:unset;cursor:pointer;padding:4px 9px;border-radius:7px;background:rgba(255,255,255,.09);font:inherit;color:inherit}button:hover{background:rgba(255,255,255,.18)}'
  + 'button.on{background:' + SKETCH_COLOR + ';color:#fff}button.save{background:#fff;color:#111;font-weight:600}'
  + 'textarea{box-sizing:border-box;width:100%;resize:none;border:1px solid rgba(255,255,255,.18);border-radius:8px;background:rgba(0,0,0,.35);color:inherit;font:inherit;padding:7px 9px;outline:none}textarea:focus{border-color:' + SKETCH_COLOR + '}'
  + '.hint{margin-top:6px;font-size:11.5px;opacity:.65}.ask{margin-bottom:8px;font-weight:600}'
  + 'input.name{box-sizing:border-box;width:100%;margin-bottom:8px;border:1px solid rgba(255,255,255,.18);border-radius:8px;background:rgba(0,0,0,.35);color:inherit;font:inherit;padding:6px 9px;outline:none}input.name:focus{border-color:' + SKETCH_COLOR + '}'
  + (touchFriend ? '.card{font-size:16px}button{padding:8px 12px}.hint{display:none}textarea{min-height:0}' : '')
  + '.rewind span{opacity:.75}.rewind input{flex:1;accent-color:' + SKETCH_COLOR + '}.rewind .when{min-width:52px;text-align:right;font-variant-numeric:tabular-nums;opacity:1}';
const makeNoteCard = () => {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;width:min(540px,calc(100vw - 32px))';
  const root = host.attachShadow({ mode: 'closed' });
  const card = document.createElement('div');
  card.className = 'card';
  const style = document.createElement('style');
  style.textContent = CARD_STYLE;
  const row = document.createElement('div');
  row.className = 'row';
  const button = (label, className, action) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    if (className) element.className = className;
    element.addEventListener('click', () => { action(); focusNote(); });
    row.append(element);
    return element;
  };
  const tools = ['pen', 'arrow', 'box'].map((tool, index) => [tool, button((friend ? '' : (index + 1) + ' ') + NOTE_LABELS[tool], '', () => setSketchTool(tool))]);
  button(NOTE_LABELS.undo, '', undoSketch);
  const grow = document.createElement('span');
  grow.className = 'grow';
  row.append(grow);
  const playFrom = button(NOTE_LABELS.playFrom, '', playFromHere);
  const save = button(NOTE_LABELS.save, 'save', () => setSketching('finish'));
  const scrub = document.createElement('div');
  scrub.className = 'row rewind';
  const scrubLabel = document.createElement('span');
  scrubLabel.textContent = NOTE_LABELS.rewind;
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.step = '1';
  const when = document.createElement('span');
  when.className = 'when';
  scrub.append(scrubLabel, slider, when);
  slider.addEventListener('input', () => setRewind(Number(slider.value)));
  const text = document.createElement('textarea');
  text.rows = 2;
  text.maxLength = 4000;
  text.placeholder = NOTE_LABELS.placeholder;
  const hint = document.createElement('div');
  hint.className = 'hint';
  card.append(row, scrub, text, hint);
  if (friend) {
    // Who the note is from, kept in this browser so it is asked once.
    const name = document.createElement('input');
    name.className = 'name';
    name.maxLength = 40;
    name.placeholder = NOTE_LABELS.name;
    name.autocomplete = 'nickname';
    name.value = friendName();
    name.addEventListener('input', () => { try { localStorage.setItem(FRIEND_NAME_KEY, name.value.trim().slice(0, 40)); } catch {} });
    card.insertBefore(name, text);
    // The maker's question, so the note answers it.
    if (friend.question) {
      const ask = document.createElement('div');
      ask.className = 'ask';
      ask.textContent = friend.question;
      card.insertBefore(ask, name);
    }
    // The on-screen keyboard covers the bottom of the page: the card stays above it.
    const viewport = window.visualViewport;
    if (viewport) {
      const place = () => { host.style.bottom = Math.max(16, innerHeight - viewport.height - viewport.offsetTop + 8) + 'px'; };
      viewport.addEventListener('resize', place);
      viewport.addEventListener('scroll', place);
    }
  }
  root.append(style, card);
  text.addEventListener('keydown', (event) => {
    const empty = !text.value;
    if (event.key === 'Escape') { event.preventDefault(); setSketching('off', true); }
    else if (event.key === 'Enter' && !event.shiftKey && !touchFriend) { event.preventDefault(); setSketching('finish'); }
    // Until something is written, the drawing keys work here too.
    else if (empty && (event.code === 'KeyZ' || event.key === 'Backspace') && !event.altKey) { event.preventDefault(); undoSketch(); }
    else if (empty && SKETCH_TOOLS[event.code] && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); setSketchTool(SKETCH_TOOLS[event.code]); }
    else if (empty && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) { event.preventDefault(); stepRewind(event.key === 'ArrowLeft' ? -1 : 1); }
  });
  for (const type of [...sketchDown, ...sketchMove, ...sketchUp, ...sketchKeys]) host.addEventListener(type, (event) => event.stopPropagation());
  return {
    host,
    text,
    update: () => {
      for (const [tool, element] of tools) element.className = sketch?.tool === tool ? 'on' : '';
      save.textContent = sketch?.asked ? NOTE_LABELS.attach : NOTE_LABELS.save;
      const frames = sketch?.rewind.length ?? 0;
      scrub.style.display = frames ? '' : 'none';
      slider.max = String(frames);
      slider.value = String(sketch?.index ?? frames);
      playFrom.style.display = sketch && sketch.index < frames && typeof window.__OHMYGAME_RESTORE__ === 'function' && nearestState(sketch.rewind[sketch.index].t) !== undefined ? '' : 'none';
      when.textContent = sketch && sketch.index < frames ? '−' + ((sketch.at - sketch.rewind[sketch.index].t) / 1000).toFixed(1) + ' s' : NOTE_LABELS.now;
      hint.textContent = (sketch?.asked ? NOTE_LABELS.hintAsked : NOTE_LABELS.hint) + (frames ? ' · ' + NOTE_LABELS.rewindHint : '');
    },
  };
};
// An earlier frame shows over the frozen game, under the drawing; "now" shows the game itself.
const paintRewind = () => {
  if (!sketch) return;
  const { view } = sketch;
  const entry = sketch.rewind[sketch.index];
  view.style.display = entry ? 'block' : 'none';
  if (!entry) return;
  const ratio = devicePixelRatio || 1;
  view.width = Math.round(innerWidth * ratio);
  view.height = Math.round(innerHeight * ratio);
  view.getContext('2d').drawImage(entry.frame, 0, 0, view.width, view.height);
};
const setRewind = (index) => {
  if (!sketch) return;
  sketch.index = Math.max(0, Math.min(sketch.rewind.length, Math.round(index)));
  paintRewind();
  sketch.card.update();
};
const stepRewind = (step) => { if (sketch) setRewind(sketch.index + step); };
const inNoteCard = (event) => !!sketch && event.composedPath().includes(sketch.card.host);
const onSketchDown = (event) => {
  if (inNoteCard(event)) return;
  swallow(event);
  if (event.type !== 'pointerdown' || event.button !== 0 || !sketch?.frame) return;
  // Keys reach the page only while it has focus, and a swallowed press doesn't move focus.
  window.focus();
  sketch.stroke = { tool: sketch.tool, points: [sketchPoint(event)] };
  paintSketch();
};
const onSketchMove = (event) => {
  if (inNoteCard(event)) return;
  swallow(event);
  if (event.type !== 'pointermove' || !sketch?.stroke) return;
  const point = sketchPoint(event);
  if (sketch.stroke.tool === 'pen') sketch.stroke.points.push(point);
  else sketch.stroke.points = [sketch.stroke.points[0], point];
  paintSketch();
};
const onSketchUp = (event) => {
  if (inNoteCard(event)) return;
  swallow(event);
  if (event.type !== 'pointerup' || !sketch?.stroke) return;
  sketch.strokes.push(sketch.stroke);
  sketch.stroke = undefined;
  paintSketch();
  focusNote();
};
const onSketchKey = (event) => {
  if (inNoteCard(event)) return;
  swallow(event);
  if (event.type !== 'keydown' || !sketch) return;
  if (event.key === 'Escape') setSketching('off', true);
  else if (event.key === 'Enter') setSketching('finish');
  else if (event.code === 'KeyZ' || event.key === 'Backspace') undoSketch();
  else if (SKETCH_TOOLS[event.code]) setSketchTool(SKETCH_TOOLS[event.code]);
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') stepRewind(event.key === 'ArrowLeft' ? -1 : 1);
};
const sketchDown = ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu', 'wheel'];
const sketchMove = ['pointermove', 'mousemove', 'touchmove'];
const sketchUp = ['pointerup', 'pointercancel', 'mouseup', 'touchend', 'touchcancel'];
const sketchKeys = ['keydown', 'keyup', 'keypress'];
const listenSketch = (method) => {
  for (const type of sketchDown) window[method](type, onSketchDown, { capture: true, passive: false });
  for (const type of sketchMove) window[method](type, onSketchMove, { capture: true, passive: false });
  for (const type of sketchUp) window[method](type, onSketchUp, { capture: true, passive: false });
  for (const type of sketchKeys) window[method](type, onSketchKey, true);
  window[method]('resize', paintSketch);
  window[method]('resize', paintRewind);
};
const encodeFrame = (canvas) => {
  let image = canvas.toDataURL('image/jpeg', 0.85);
  if (image.length > 5_000_000) image = canvas.toDataURL('image/jpeg', 0.6);
  return { image, width: canvas.width, height: canvas.height };
};
// The note as the agent reads it: the frame as it was and with the drawing on it,
// the marks in fractions of the page, the last seconds of input and the game's state.
const noteReport = () => {
  const text = sketch.card.text.value.trim();
  if (!sketch.frame || (!text && !sketch.strokes.length)) return null;
  const width = Math.max(1, innerWidth), height = Math.max(1, innerHeight);
  // The moment the note is about: the frozen frame, or an earlier one it was rewound to.
  const earlier = sketch.rewind[sketch.index];
  const { frame, scale } = earlier || sketch.frame;
  const moment = earlier ? earlier.t : sketch.at;
  const report = { frame: encodeFrame(frame) };
  const leadup = leadupSheet(moment, earlier ? undefined : sketch.frame.frame);
  if (leadup) report.leadup = leadup;
  if (sketch.strokes.length) {
    const drawn = document.createElement('canvas');
    drawn.width = frame.width;
    drawn.height = frame.height;
    const context = drawn.getContext('2d');
    context.drawImage(frame, 0, 0);
    for (const stroke of sketch.strokes) drawStroke(context, stroke, scale);
    report.sketch = encodeFrame(drawn);
  }
  const shapes = sketch.strokes.map((stroke) => {
    const all = stroke.points;
    const points = all.length > 64 ? Array.from({ length: 64 }, (_, index) => all[Math.floor(index * all.length / 64)]).concat([all[all.length - 1]]) : all;
    const shape = { kind: stroke.tool, points: points.map(([x, y]) => [x / width, y / height]) };
    const [start, end] = [all[0], all[all.length - 1]];
    const spot = stroke.tool === 'box' ? [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2] : stroke.tool === 'arrow' ? end : undefined;
    const element = spot && document.elementFromPoint(spot[0], spot[1]);
    if (element instanceof Element && !(element instanceof HTMLCanvasElement) && element !== document.documentElement && element !== document.body && element !== sketch.card.host) shape.target = describe(element);
    return shape;
  });
  report.note = {
    text,
    shapes,
    viewport: { width, height },
    pageTime: sketch.at / 1000,
    inputs: sketch.inputs.map((entry) => ({ ...entry, t: (entry.t - sketch.at) / 1000 })),
    ...(earlier ? { frameTime: (moment - sketch.at) / 1000 } : {}),
  };
  const state = earlier ? nearestState(moment) : sketch.state;
  if (state !== undefined) report.note.state = state;
  return report;
};
// The game's state nearest a moment among the rewind frames that have one, and the freeze's.
const nearestState = (moment) => {
  let best;
  for (const entry of [...sketch.rewind, { t: sketch.at, state: sketch.state }]) {
    if (entry.state === undefined) continue;
    if (!best || Math.abs(entry.t - moment) < Math.abs(best.t - moment)) best = entry;
  }
  return best?.state;
};
// What led up to the moment: up to 8 frames from the seconds before it, in one picture, labelled
// with how long before the moment each was. A model reads one picture more easily than a clip.
const LEADUP_SECONDS = 3;
const leadupSheet = (moment, current) => {
  const frames = sketch.rewind.filter((entry) => entry.t <= moment && moment - entry.t <= LEADUP_SECONDS * 1000).map((entry) => ({ t: entry.t, frame: entry.frame }));
  if (current) frames.push({ t: moment, frame: current });
  if (frames.length < 2) return undefined;
  const count = Math.min(8, frames.length);
  const picked = Array.from({ length: count }, (_, index) => frames[Math.round(index * (frames.length - 1) / (count - 1))]);
  const columns = Math.min(4, count), rows = Math.ceil(count / columns);
  const cellWidth = 360, cellHeight = Math.max(1, Math.round(cellWidth * Math.max(1, innerHeight) / Math.max(1, innerWidth)));
  const sheet = document.createElement('canvas');
  sheet.width = columns * cellWidth;
  sheet.height = rows * cellHeight;
  const draw = sheet.getContext('2d');
  draw.fillStyle = '#000';
  draw.fillRect(0, 0, sheet.width, sheet.height);
  draw.font = '600 15px system-ui, -apple-system, sans-serif';
  picked.forEach((entry, index) => {
    const x = (index % columns) * cellWidth, y = Math.floor(index / columns) * cellHeight;
    draw.drawImage(entry.frame, x, y, cellWidth, cellHeight);
    const label = entry.t === moment ? '0 s' : '−' + ((moment - entry.t) / 1000).toFixed(1) + ' s';
    draw.fillStyle = 'rgba(0, 0, 0, .7)';
    draw.fillRect(x + 6, y + 6, draw.measureText(label).width + 12, 24);
    draw.fillStyle = '#fff';
    draw.fillText(label, x + 12, y + 23);
    draw.strokeStyle = 'rgba(255, 255, 255, .35)';
    draw.strokeRect(x + 0.5, y + 0.5, cellWidth - 1, cellHeight - 1);
  });
  return encodeFrame(sheet);
};
let shownToast;
const noteToast = (text, shown = 1100) => {
  shownToast?.remove();
  const toast = shownToast = document.createElement('div');
  toast.textContent = text;
  toast.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;box-sizing:border-box;max-width:calc(100vw - 32px);padding:8px 14px;border-radius:18px;text-align:center;background:rgba(20,20,24,.9);color:#fff;font:600 13px/1.2 system-ui,-apple-system,sans-serif;pointer-events:none;transition:opacity .3s';
  document.documentElement.append(toast);
  setTimeout(() => { toast.style.opacity = '0'; }, shown);
  setTimeout(() => toast.remove(), shown + 400);
};
// Keeping the person's place: a game that defines window.__OHMYGAME_RESTORE__(state) beside
// __OHMYGAME_STATE__ comes back where it was after a reload for new code or F5 in the game, and
// can go back to a note's moment. Shift+F5 and the editor's refresh start it fresh.
const KEEP_KEY = 'ohmygame:keep-place';
const KEEP_SECONDS = 60;
const keepPlace = () => {
  const state = context.source === 'playtest' ? undefined : gameState();
  try {
    if (state === undefined) sessionStorage.removeItem(KEEP_KEY);
    else sessionStorage.setItem(KEEP_KEY, JSON.stringify({ at: Date.now(), path: location.pathname, state }));
  } catch {}
};
const reloadKeepingPlace = () => {
  keepPlace();
  location.reload();
};
const restoreGame = (state, quiet = false) => {
  const restore = window.__OHMYGAME_RESTORE__;
  if (typeof restore !== 'function') {
    if (!quiet) noteToast(NOTE_LABELS.cantRestore);
    return;
  }
  try {
    Promise.resolve(restore(state)).then(() => noteToast(NOTE_LABELS.restored), () => noteToast(NOTE_LABELS.restoreFailed));
  } catch {
    noteToast(NOTE_LABELS.restoreFailed);
  }
};
// After a reload that kept the place, the game may define its hook only once it has loaded.
const resumePlace = () => {
  let kept;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEEP_KEY) || 'null');
    sessionStorage.removeItem(KEEP_KEY);
  } catch {}
  if (!kept || kept.path !== location.pathname || Date.now() - kept.at > KEEP_SECONDS * 1000) return;
  const started = Date.now();
  const wait = setInterval(() => {
    if (typeof window.__OHMYGAME_RESTORE__ === 'function') {
      clearInterval(wait);
      restoreGame(kept.state, true);
    } else if (Date.now() - started > 15_000) clearInterval(wait);
  }, 100);
};
resumePlace();
// From the note card: keep the note, if it says anything, and play on from the moment it shows.
const playFromHere = () => {
  if (!sketch || sketch.index >= sketch.rewind.length) return;
  const state = nearestState(sketch.rewind[sketch.index].t);
  setSketching('finish');
  if (state !== undefined) restoreGame(state);
};
const releaseFrames = () => {
  frozen = false;
  const waiting = [...heldFrames.values()];
  heldFrames.clear();
  if (waiting.length) nativeFrame((time) => {
    for (const callback of waiting) {
      try { callback(time); } catch (error) { setTimeout(() => { throw error; }); }
    }
  });
};
// 'drawing' freezes the game for a note; 'finish' keeps what is written and drawn; 'off' puts it away.
// The editor asks with 'drawing' when the person wants the note in the chat; F1 in the game
// starts one for the notes alone. The page reports how a note ended unless the editor put it away,
// and the editor can't put away a note it didn't ask for.
const setSketching = (state, report = false, asked = true) => {
  if (state === 'drawing') {
    if (sketch) {
      if (asked) { sketch.asked = true; sketch.card.update(); }
      return;
    }
    setPicking(false);
    releaseKeys();
    if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
    const layer = document.createElement('canvas');
    layer.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483646;pointer-events:none;box-shadow:inset 0 0 0 3px ' + SKETCH_COLOR;
    const view = document.createElement('canvas');
    view.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483645;pointer-events:none;display:none';
    const card = makeNoteCard();
    const rewind = rewindFrames.slice();
    sketch = { layer, view, card, asked, tool: 'pen', strokes: [], at: performance.now(), inputs: inputLog.slice(), state: gameState(), rewind, index: rewind.length };
    card.update();
    document.documentElement.append(view, layer, card.host);
    if (friendHost) friendHost.style.display = 'none';
    document.documentElement.style.cursor = 'crosshair';
    listenSketch('addEventListener');
    focusNote();
    // Runs after the game's own callback this frame, so its canvases still hold what it drew.
    nativeFrame(() => {
      if (!sketch || sketch.layer !== layer) return;
      sketch.frame = captureFrame();
      frozen = true;
      paintSketch();
    });
    return;
  }
  if (!sketch || (state === 'off' && !report && !sketch.asked)) return;
  const finished = state === 'finish' ? noteReport() : null;
  const wasAsked = sketch.asked;
  listenSketch('removeEventListener');
  sketch.layer.remove();
  sketch.view.remove();
  sketch.card.host.remove();
  sketch = undefined;
  if (friendHost) friendHost.style.display = '';
  document.documentElement.style.cursor = '';
  releaseFrames();
  if (finished || (wasAsked && (state === 'finish' || report))) send({ type: 'sketch', sketch: finished }, endpoint + '&sketch=1');
  if (finished) noteToast(wasAsked ? NOTE_LABELS.attached : NOTE_LABELS.saved);
};
// Fast in-game Quick Ask (F2): freezes the frame without leaving the game and asks Aineko directly.
const onQuickAskKey = (event) => {
  if (!quickAsk) return;
  if (event.key === 'Escape' || event.code === 'F2') { swallow(event); setQuickAsk(false); return; }
  if (!quickAsk.host.contains(event.target)) swallow(event);
};
const setQuickAsk = (open) => {
  if (friend) return;
  if (!open) {
    if (!quickAsk) return;
    quickAsk.abort?.abort();
    window.removeEventListener('keydown', onQuickAskKey, true);
    quickAsk.host.remove();
    quickAsk = undefined;
    releaseFrames();
    return;
  }
  if (quickAsk) { quickAsk.input.focus(); return; }
  if (sketch) setSketching('off', true);
  setPicking(false);
  releaseKeys();
  if (document.pointerLockElement && document.exitPointerLock) document.exitPointerLock();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:min(420px,calc(100vw - 32px));max-height:min(72vh,560px)';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = ':host{all:initial;font-family:system-ui,-apple-system,sans-serif;color:#f5f5f7}*{box-sizing:border-box}.qa{display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:14px;background:rgba(18,19,23,.94);border:1px solid rgba(255,255,255,.16);box-shadow:0 16px 40px rgba(0,0,0,.5);backdrop-filter:blur(12px);max-height:min(72vh,560px)}.qa-head{display:flex;align-items:center;justify-content:space-between;gap:8px}.qa-head-right{display:flex;align-items:center;gap:6px}.qa-title{font-size:12px;font-weight:700;letter-spacing:.02em;display:flex;align-items:center;gap:6px}.qa-badge{font-size:10px;font-weight:600;padding:2px 6px;border-radius:999px;background:rgba(255,255,255,.12);color:#d4d4d8}.qa-toggle{all:unset;cursor:pointer;font-size:11px;font-weight:600;padding:3px 7px;border-radius:6px;background:rgba(255,255,255,.08);color:#a1a1aa;border:1px solid transparent}.qa-toggle:hover{background:rgba(255,255,255,.14);color:#fff}.qa-toggle[aria-pressed="true"]{background:rgba(255,107,53,.2);border-color:rgba(255,107,53,.55);color:#ffd5c4}.qa-close{all:unset;cursor:pointer;font-size:12px;color:#a1a1aa;padding:3px 7px;border-radius:6px}.qa-close:hover{background:rgba(255,255,255,.1);color:#fff}.qa-log{display:flex;flex-direction:column;gap:8px;overflow:auto;max-height:300px;padding-right:2px}.qa-msg{font-size:13px;line-height:1.45;white-space:pre-wrap;word-break:break-word;padding:8px 10px;border-radius:10px}.qa-user{background:rgba(255,255,255,.1);align-self:flex-end;max-width:92%}.qa-assistant{background:rgba(255,107,53,.13);border:1px solid rgba(255,107,53,.32);align-self:stretch}.qa-meta{font-size:11px;color:#a1a1aa;margin-top:4px}.qa-err{font-size:12px;color:#fca5a5;padding:6px 8px;border-radius:8px;background:rgba(239,68,68,.15)}.qa-actions{display:flex;gap:6px;flex-wrap:wrap}.qa-btn{all:unset;cursor:pointer;font-size:12px;font-weight:600;padding:5px 10px;border-radius:8px;background:rgba(255,255,255,.11);color:#f5f5f7}.qa-btn:hover{background:rgba(255,255,255,.2)}.qa-btn.primary{background:' + SKETCH_COLOR + ';color:#fff}.qa-btn.primary:hover{filter:brightness(1.08)}.qa-btn:disabled{opacity:.45;cursor:default}.qa-form{display:flex;gap:6px;align-items:flex-end}.qa-input{flex:1;min-height:38px;max-height:110px;resize:vertical;padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.06);color:#fff;font:13px/1.35 system-ui,-apple-system,sans-serif;outline:none}.qa-input:focus{border-color:' + SKETCH_COLOR + '}';
  const box = document.createElement('div');
  box.className = 'qa';
  const head = document.createElement('div');
  head.className = 'qa-head';
  const title = document.createElement('div');
  title.className = 'qa-title';
  const badge = document.createElement('span');
  badge.className = 'qa-badge';
  badge.textContent = 'F2';
  title.append('Quick Ask', badge);
  const headRight = document.createElement('div');
  headRight.className = 'qa-head-right';
  const screenToggle = document.createElement('button');
  screenToggle.type = 'button';
  screenToggle.className = 'qa-toggle';
  screenToggle.setAttribute('aria-pressed', 'false');
  screenToggle.title = 'Attach frozen game frame (off by default for fastest answers)';
  screenToggle.textContent = 'Screen: off';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'qa-close';
  closeBtn.textContent = 'Esc';
  closeBtn.addEventListener('click', () => setQuickAsk(false));
  headRight.append(screenToggle, closeBtn);
  head.append(title, headRight);
  const log = document.createElement('div');
  log.className = 'qa-log';
  log.style.display = 'none';
  const actions = document.createElement('div');
  actions.className = 'qa-actions';
  actions.style.display = 'none';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'qa-btn';
  saveBtn.textContent = 'Save as note';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'qa-btn';
  copyBtn.textContent = 'Copy answer';
  actions.append(saveBtn, copyBtn);
  const form = document.createElement('div');
  form.className = 'qa-form';
  const input = document.createElement('textarea');
  input.className = 'qa-input';
  input.rows = 1;
  input.placeholder = 'Ask Aineko about the game, a value, or jot an idea…';
  const askBtn = document.createElement('button');
  askBtn.type = 'button';
  askBtn.className = 'qa-btn primary';
  askBtn.textContent = 'Ask';
  form.append(input, askBtn);
  box.append(head, log, actions, form);
  root.append(style, box);
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'wheel', 'touchstart', 'touchend', 'click', 'keydown', 'keyup']) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }
  const stateSnapshot = gameState();
  const inputsSnapshot = inputLog.slice();
  const at = performance.now();
  quickAsk = { host, input, log, actions, askBtn, saveBtn, copyBtn, history: [], state: stateSnapshot, inputs: inputsSnapshot, at, pending: false, includeFrame: false };
  screenToggle.addEventListener('click', () => {
    if (!quickAsk) return;
    quickAsk.includeFrame = !quickAsk.includeFrame;
    screenToggle.setAttribute('aria-pressed', quickAsk.includeFrame ? 'true' : 'false');
    screenToggle.textContent = quickAsk.includeFrame ? 'Screen: on' : 'Screen: off';
  });
  const formatMeta = (payload) => {
    const first = typeof payload.firstTokenMs === 'number' ? (payload.firstTokenMs / 1000).toFixed(1) + 's first' : '';
    const total = typeof payload.durationMs === 'number' ? (payload.durationMs / 1000).toFixed(1) + 's' : '';
    const timing = first && total ? first + ' / ' + total : (total || first);
    return [payload.model, timing, payload.warm ? 'warm' : ''].filter(Boolean).join(' · ');
  };
  const renderHistory = (errorText) => {
    log.textContent = '';
    log.style.display = quickAsk.history.length || errorText ? 'flex' : 'none';
    for (const item of quickAsk.history) {
      const el = document.createElement('div');
      el.className = 'qa-msg ' + (item.role === 'user' ? 'qa-user' : 'qa-assistant');
      el.textContent = item.text;
      if (item.meta) {
        const meta = document.createElement('div');
        meta.className = 'qa-meta';
        meta.textContent = item.meta;
        el.append(meta);
      }
      log.append(el);
    }
    if (errorText) {
      const err = document.createElement('div');
      err.className = 'qa-err';
      err.textContent = errorText;
      log.append(err);
    }
    actions.style.display = quickAsk.history.length ? 'flex' : 'none';
    log.scrollTop = log.scrollHeight;
  };
  const submit = async () => {
    if (!quickAsk || quickAsk.pending) return;
    const question = input.value.trim();
    if (!question) return;
    const prior = quickAsk.history.map(({ role, text }) => ({ role, text }));
    quickAsk.history.push({ role: 'user', text: question });
    const draft = { role: 'assistant', text: '…', meta: '' };
    quickAsk.history.push(draft);
    input.value = '';
    quickAsk.pending = true;
    askBtn.disabled = true;
    askBtn.textContent = '…';
    renderHistory();
    const controller = new AbortController();
    quickAsk.abort = controller;
    try {
      const frame = quickAsk.includeFrame && quickAsk.frame
        ? { image: quickAsk.frame.frame.toDataURL('image/jpeg', 0.78), width: quickAsk.frame.frame.width, height: quickAsk.frame.frame.height }
        : undefined;
      const response = await fetch(endpoint + '&ask=1&stream=1', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
        body: JSON.stringify({
          question,
          history: prior,
          path: location.pathname + location.search + location.hash,
          viewport: { width: innerWidth, height: innerHeight },
          inputs: quickAsk.inputs.map((item) => ({ ...item, t: (item.t - quickAsk.at) / 1000 })),
          ...(quickAsk.state !== undefined ? { state: quickAsk.state } : {}),
          ...(frame ? { frame } : {}),
        }),
        signal: controller.signal,
      });
      if (!quickAsk) return;
      const contentType = response.headers.get('content-type') || '';
      if (!response.ok || !contentType.includes('application/x-ndjson') || !response.body) {
        const payload = await response.json().catch(() => ({}));
        if (!quickAsk) return;
        if (!response.ok || typeof payload.answer !== 'string') {
          quickAsk.history.pop();
          renderHistory(payload.error || ('Quick Ask failed (' + response.status + ')'));
        } else {
          draft.text = payload.answer;
          draft.meta = formatMeta(payload);
          renderHistory();
        }
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = false;
      const handleLine = (line) => {
        if (!line || !quickAsk) return;
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'delta' && typeof event.text === 'string') {
          draft.text = event.text;
          renderHistory();
        } else if (event.type === 'done' && event.reply && typeof event.reply.answer === 'string') {
          finished = true;
          draft.text = event.reply.answer;
          draft.meta = formatMeta(event.reply);
          renderHistory();
        } else if (event.type === 'error') {
          finished = true;
          quickAsk.history.pop();
          renderHistory(event.error || 'Quick Ask failed.');
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (value) {
          buffer += decoder.decode(value, { stream: !done });
          let newline;
          while ((newline = buffer.indexOf('\\n')) !== -1) {
            handleLine(buffer.slice(0, newline).trim());
            buffer = buffer.slice(newline + 1);
          }
        }
        if (done) break;
      }
      if (buffer.trim()) handleLine(buffer.trim());
      if (quickAsk && !finished && draft.text === '…') {
        quickAsk.history.pop();
        renderHistory('Quick Ask ended without an answer.');
      }
    } catch (error) {
      if (quickAsk) {
        if (draft.text === '…') quickAsk.history.pop();
        if (!controller.signal.aborted) renderHistory(error instanceof Error ? error.message : 'Quick Ask failed.');
      }
    } finally {
      if (quickAsk) {
        quickAsk.pending = false;
        quickAsk.abort = undefined;
        askBtn.disabled = false;
        askBtn.textContent = 'Ask';
        input.focus();
      }
    }
  };
  askBtn.addEventListener('click', () => void submit());
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); setQuickAsk(false); }
    else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void submit(); }
  });
  copyBtn.addEventListener('click', () => {
    const last = [...(quickAsk?.history || [])].reverse().find((item) => item.role === 'assistant');
    if (last && navigator.clipboard?.writeText) void navigator.clipboard.writeText(last.text).then(() => noteToast('Copied answer'), () => {});
  });
  saveBtn.addEventListener('click', () => {
    if (!quickAsk) return;
    const summary = quickAsk.history.map((item) => (item.role === 'user' ? 'Q: ' : 'A: ') + item.text).join('\\n\\n');
    const captured = quickAsk.frame || captureFrame();
    const note = {
      text: summary.slice(0, 4000),
      viewport: { width: innerWidth, height: innerHeight },
      pageTime: quickAsk.at / 1000,
      shapes: [],
      inputs: quickAsk.inputs.map((item) => ({ ...item, t: (item.t - quickAsk.at) / 1000 })),
      ...(quickAsk.state !== undefined ? { state: quickAsk.state } : {}),
      frame: { image: captured.frame.toDataURL('image/jpeg', 0.85), width: captured.frame.width, height: captured.frame.height },
    };
    send({ type: 'sketch', sketch: note }, endpoint + '&sketch=1');
    setQuickAsk(false);
    noteToast(NOTE_LABELS.saved);
  });
  document.documentElement.append(host);
  window.addEventListener('keydown', onQuickAskKey, true);
  input.focus();
  void fetch(endpoint + '&ask=1&warm=1', { method: 'POST' }).catch(() => {});
  nativeFrame(() => {
    if (!quickAsk || quickAsk.host !== host) return;
    quickAsk.frame = captureFrame();
    frozen = true;
  });
};
// F1 leaves a note without leaving the game; F2 opens Quick Ask; F5 reloads it and keeps the person's place.
window.addEventListener('keydown', (event) => {
  if (!event.isTrusted) return;
  if (event.code === 'F5' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    swallow(event);
    if (event.shiftKey) {
      try { sessionStorage.removeItem(KEEP_KEY); } catch {}
      location.reload();
    } else reloadKeepingPlace();
    return;
  }
  if (!friend && event.code === 'F2' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    swallow(event);
    setQuickAsk(!quickAsk);
    return;
  }
  if (event.code !== 'F1' || (friend && friend.feedback === false)) return;
  swallow(event);
  if (quickAsk) setQuickAsk(false);
  if (!sketch) setSketching('drawing', false, false);
}, true);
// A friend has no F1 on a phone: a small button in the corner opens the note instead, and
// another opens what came with the link (the game's tuning values and the maker's panels).
let friendHost;
const FRIEND_BAR_STYLE = ':host{all:initial}.bar{display:flex;gap:6px;justify-content:flex-end}'
  + 'button.pill{all:unset;cursor:pointer;display:flex;align-items:center;gap:6px;padding:8px 12px;border-radius:999px;background:rgba(20,20,24,.72);color:#fff;font:600 13px/1 system-ui,-apple-system,sans-serif;border:1px solid rgba(255,255,255,.22);box-shadow:0 2px 10px rgba(0,0,0,.35);-webkit-tap-highlight-color:transparent;touch-action:manipulation}button.pill:hover,button.pill.on{background:rgba(20,20,24,.92)}'
  + 'i{width:8px;height:8px;border-radius:50%;background:' + SKETCH_COLOR + '}'
  + '.drawer{position:fixed;top:calc(56px + env(safe-area-inset-top, 0px));right:calc(10px + env(safe-area-inset-right, 0px));width:min(340px,calc(100vw - 20px));max-height:calc(100vh - 76px);display:flex;flex-direction:column;box-sizing:border-box;border-radius:12px;background:rgba(20,20,24,.94);color:#f4f4f5;font:13px/1.35 system-ui,-apple-system,sans-serif;border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 30px rgba(0,0,0,.45);overflow:hidden}.drawer[hidden],section[hidden]{display:none}'
  + '.tabs{display:flex;gap:4px;padding:8px;border-bottom:1px solid rgba(255,255,255,.1);flex-wrap:wrap}.tabs button,.reset{all:unset;cursor:pointer;padding:4px 9px;border-radius:7px;background:rgba(255,255,255,.09)}.tabs button.on{background:#fff;color:#111;font-weight:600}.tabs .x{margin-left:auto}'
  + 'section{overflow:auto;padding:4px 10px 12px;flex:1}section.frame{padding:0;height:min(60vh,520px);flex:none}iframe{border:0;width:100%;height:100%;display:block;background:#fff}'
  + '.tune{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px}.tune.moved span::after{content:" •";color:' + SKETCH_COLOR + '}output{font-variant-numeric:tabular-nums;opacity:.8}input[type=range]{width:100%;margin:4px 0 0;accent-color:' + SKETCH_COLOR + '}input[type=checkbox]{accent-color:' + SKETCH_COLOR + '}.reset{display:inline-block;margin-top:14px}';
const friendButton = () => {
  const host = friendHost = document.createElement('div');
  host.style.cssText = 'position:fixed;top:calc(10px + env(safe-area-inset-top, 0px));right:calc(10px + env(safe-area-inset-right, 0px));z-index:2147483644';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = FRIEND_BAR_STYLE;
  const bar = document.createElement('div');
  bar.className = 'bar';
  const pill = (label, dot, action) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pill';
    if (dot) button.append(document.createElement('i'));
    button.append(label);
    button.addEventListener('click', action);
    bar.append(button);
    return button;
  };
  root.append(style, bar);
  if (friend.tuning || friend.panels) {
    const drawer = makeFriendDrawer();
    const toggle = pill(friend.panels ? NOTE_LABELS.tools : NOTE_LABELS.tune, false, () => drawer.show(drawer.element.hidden));
    drawer.onToggle = (open) => toggle.classList.toggle('on', open);
    root.append(drawer.element);
  }
  if (friend.feedback !== false) pill(NOTE_LABELS.leave, true, () => { if (!sketch) setSketching('drawing', false, false); });
  // A press on the bar or the drawer is not a press in the game.
  for (const type of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'touchmove', 'wheel', 'click', 'keydown', 'keyup']) host.addEventListener(type, (event) => event.stopPropagation());
  const mount = () => { if (!host.isConnected) document.documentElement.append(host); };
  mount();
  // A game that rebuilds the page takes the button with it.
  setInterval(mount, 2000);
  const asked = friend.question ? NOTE_LABELS.asks + friend.question : '';
  if (friend.feedback !== false) setTimeout(() => noteToast(asked ? asked + ' ' + NOTE_LABELS.answer : NOTE_LABELS.invite, asked ? 7000 : 4500), 1500);
  else if (asked) setTimeout(() => noteToast(asked, 7000), 1500);
};
// The game's own setter, which may appear long after the page loads or be
// replaced when the game restarts itself. Only ids and values reach it.
const tuningWanted = new Map();
let tuningApplied = new Map();
let tuningGame;
let tuningSetter;
let tuningReported = false;
let tuningTimer;
const applyTuning = () => {
  const game = window.__OHMYGAME_TUNING__;
  if (!game || typeof game.set !== 'function') return;
  if (game !== tuningGame || game.set !== tuningSetter) { tuningGame = game; tuningSetter = game.set; tuningApplied = new Map(); }
  if (!tuningReported) { tuningReported = true; send({ type: 'tuning' }); }
  for (const [id, value] of tuningWanted) {
    if (tuningApplied.get(id) === value) continue;
    tuningApplied.set(id, value);
    try { game.set(id, value); } catch (error) {
      send({ type: 'diagnostic', diagnostic: { kind: 'runtime', message: text(error) } });
    }
  }
};
const wantTuning = (values) => {
  tuningWanted.clear();
  for (const [id, value] of Object.entries(values)) tuningWanted.set(id, value);
  applyTuning();
  if (!tuningTimer && tuningWanted.size) tuningTimer = setInterval(applyTuning, 500);
};
// A plugin's gamepad map presses keys for a game that only reads the
// keyboard: only while the page has focus, and every key goes on blur, on
// disconnect and when the map changes. A game that reads the pad itself gets
// it as it is, and the map stops, so no input arrives twice.
const readPads = navigator.getGamepads ? navigator.getGamepads.bind(navigator) : undefined;
let padMap;
let padFrame;
let gameReadsPads = false;
const heldKeys = new Set();
const KEY_CODES = { Space: 32, Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17, AltLeft: 18, AltRight: 18 };
const keyOf = (code) => {
  if (code.startsWith('Key')) return [code.slice(3).toLowerCase(), code.charCodeAt(3)];
  if (code.startsWith('Digit')) return [code.slice(5), code.charCodeAt(5)];
  if (/^F[0-9]+$/.test(code)) return [code, 111 + Number(code.slice(1))];
  if (code === 'Space') return [' ', 32];
  const modifier = code.startsWith('Arrow') ? code : code.replace(/(Left|Right)$/, '');
  return [modifier, KEY_CODES[code]];
};
const pressKey = (code, down) => {
  const [key, keyCode] = keyOf(code);
  const side = code.startsWith('Arrow') ? 0 : code.endsWith('Left') ? 1 : code.endsWith('Right') ? 2 : 0;
  const held = (name) => [...heldKeys].some((item) => item.startsWith(name));
  const event = new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key, location: side, shiftKey: held('Shift'), ctrlKey: held('Control'), altKey: held('Alt'), bubbles: true, cancelable: true, composed: true });
  // Older games read keyCode, which the constructor can't set.
  for (const name of ['keyCode', 'which']) Object.defineProperty(event, name, { get: () => keyCode });
  (document.activeElement || document.body || document.documentElement).dispatchEvent(event);
};
const releaseKeys = () => {
  for (const code of heldKeys) pressKey(code, false);
  heldKeys.clear();
};
if (readPads) navigator.getGamepads = function () {
  if (!gameReadsPads) {
    gameReadsPads = true;
    releaseKeys();
    if (padMap) console.info('Manfred: this game reads the gamepad itself, so the input map is off.');
  }
  return readPads();
};
const pollPad = () => {
  padFrame = undefined;
  if (!padMap || gameReadsPads) return;
  const pad = document.hasFocus() ? [...readPads()].find((item) => item && item.connected && item.mapping === 'standard') : undefined;
  const wanted = new Set();
  if (pad) {
    for (const [index, code] of padMap.buttons) if (pad.buttons[index] && pad.buttons[index].pressed) wanted.add(code);
    for (const [axis, direction, code] of padMap.axes) if ((pad.axes[axis] || 0) * direction > padMap.deadZone) wanted.add(code);
  }
  for (const code of [...heldKeys]) if (!wanted.has(code)) { heldKeys.delete(code); pressKey(code, false); }
  // Modifiers go down first, so the keys pressed with them carry them.
  const modifier = (code) => /^(Shift|Control|Alt)/.test(code) ? 0 : 1;
  for (const code of [...wanted].sort((a, b) => modifier(a) - modifier(b))) if (!heldKeys.has(code)) { heldKeys.add(code); pressKey(code, true); }
  padFrame = requestAnimationFrame(pollPad);
};
const usePadMap = (map) => {
  releaseKeys();
  padMap = readPads && map ? map : undefined;
  if (padMap && padFrame === undefined) padFrame = requestAnimationFrame(pollPad);
};
window.addEventListener('blur', releaseKeys);
window.addEventListener('gamepaddisconnected', releaseKeys);
let reloadEvents;
const connectReload = () => {
  if (friend || (reloadEvents && reloadEvents.readyState !== EventSource.CLOSED)) return;
  reloadEvents = new EventSource(endpoint + '&events=1');
  // The daemon forgets who listens when the stream drops, so say it again.
  reloadEvents.onopen = () => { tuningReported = false; };
  reloadEvents.onmessage = (event) => {
    const state = JSON.parse(event.data);
    if (revision !== undefined && revision !== state.reload) reloadKeepingPlace();
    revision = state.reload;
    if (typeof state.pick === 'boolean') setPicking(state.pick);
    if (state.sketch === 'note') setSketching('drawing', false, false);
    else if (['drawing', 'finish', 'off'].includes(state.sketch)) setSketching(state.sketch);
    if (typeof state.quickAsk === 'boolean') setQuickAsk(state.quickAsk);
    if (state.cover) sendCover();
    if (state.panel && typeof state.panel.id === 'string') deliverPanel(state.panel.id, state.panel.payload);
    if (state.tuning) wantTuning(state.tuning);
    if (state.inputMap !== undefined) usePadMap(state.inputMap);
    if (state.restore !== undefined) restoreGame(state.restore);
  };
};
connectReload();
// A friend's tuning: the values they move last in their browser, reach the game like the
// editor's drafts, and go with every note they send. Nothing is saved anywhere else.
const FRIEND_TUNING_KEY = 'ohmygame:playtest-tuning:' + (friend && friend.root || '');
const friendTuning = new Map();
const friendTuned = () => friendTuning.size ? Object.fromEntries(friendTuning) : undefined;
const applyFriendTuning = () => {
  try { localStorage.setItem(FRIEND_TUNING_KEY, JSON.stringify(Object.fromEntries(friendTuning))); } catch {}
  wantTuning(Object.fromEntries((friend.tuning || []).map((item) => [item.id, friendTuning.has(item.id) ? friendTuning.get(item.id) : item.value])));
};
if (friend && friend.tuning) {
  try {
    const saved = JSON.parse(localStorage.getItem(FRIEND_TUNING_KEY) || '{}');
    for (const item of friend.tuning) {
      const value = saved[item.id];
      if (typeof value !== typeof item.value || value === item.value) continue;
      friendTuning.set(item.id, typeof value === 'number' ? Math.min(item.max, Math.max(item.min, value)) : value);
    }
  } catch {}
  if (friendTuning.size) applyFriendTuning();
}
// The maker's panels run in frames of their own, with no access to the page, and talk only to
// the game in it: what a panel sends reaches the game as the editor's relay would deliver it.
const panelFrames = new Map();
const deliverPanel = (panelId, payload) => {
  try { window.__OHMYGAME_PANEL__?.onMessage?.(panelId, payload); } catch {}
  try { window.dispatchEvent(new CustomEvent('ohmygame:panel', { detail: { panelId, payload } })); } catch {}
};
const plainPayload = (payload) => {
  const json = JSON.stringify(payload ?? null);
  return json && json.length <= 32_000 ? JSON.parse(json) : undefined;
};
const decimals = (step) => Math.min(6, Math.max(0, -Math.floor(Math.log10(step))));
const makeFriendDrawer = () => {
  const element = document.createElement('div');
  element.className = 'drawer';
  element.hidden = true;
  const tabs = document.createElement('div');
  tabs.className = 'tabs';
  element.append(tabs);
  const views = [];
  const drawer = { element, onToggle: () => {}, show: (open) => {} };
  const select = (view) => {
    for (const other of views) { other.tab.className = other === view ? 'on' : ''; other.section.hidden = other !== view; }
    view.open?.();
  };
  const addView = (label, section, open) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.textContent = label;
    const view = { tab, section, open };
    tab.addEventListener('click', () => select(view));
    tabs.append(tab);
    element.append(section);
    views.push(view);
  };
  if (friend.tuning) {
    const section = document.createElement('section');
    const rows = [];
    for (const item of friend.tuning) {
      const label = document.createElement('label');
      label.className = 'tune';
      const name = document.createElement('span');
      name.textContent = item.label;
      label.append(name);
      const current = () => friendTuning.has(item.id) ? friendTuning.get(item.id) : item.value;
      const change = (value) => {
        if (value === item.value) friendTuning.delete(item.id); else friendTuning.set(item.id, value);
        applyFriendTuning();
        update();
      };
      let update;
      if (typeof item.value === 'boolean') {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.addEventListener('change', () => change(box.checked));
        label.append(box);
        section.append(label);
        update = () => { box.checked = current(); label.classList.toggle('moved', friendTuning.has(item.id)); };
      } else {
        const step = item.step || (item.max - item.min) / 100;
        const output = document.createElement('output');
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = String(item.min);
        slider.max = String(item.max);
        slider.step = String(step);
        slider.setAttribute('aria-label', item.label);
        slider.addEventListener('input', () => change(Number(Number(slider.value).toFixed(decimals(step)))));
        label.append(output);
        section.append(label, slider);
        update = () => { slider.value = String(current()); output.textContent = String(current()); label.classList.toggle('moved', friendTuning.has(item.id)); };
      }
      update();
      rows.push(() => update());
    }
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'reset';
    reset.textContent = NOTE_LABELS.reset;
    reset.addEventListener('click', () => { friendTuning.clear(); applyFriendTuning(); for (const row of rows) row(); });
    section.append(reset);
    addView(NOTE_LABELS.tune, section);
  }
  for (const panel of friend.panels || []) {
    const section = document.createElement('section');
    section.className = 'frame';
    // The frame loads when the panel is first opened, and stays so it hears the game.
    addView(panel.title, section, () => {
      if (panelFrames.has(panel.id)) return;
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts allow-forms');
      frame.title = panel.title;
      frame.src = new URL(${JSON.stringify(PLAYTEST_LINK_PANELS)} + '/' + panel.id + '.html', new URL(friend.root || './', location.href)).href;
      panelFrames.set(panel.id, frame);
      section.append(frame);
    });
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'x';
  close.textContent = '\u00d7';
  close.setAttribute('aria-label', NOTE_LABELS.close);
  close.addEventListener('click', () => drawer.show(false));
  tabs.append(close);
  drawer.show = (open) => {
    element.hidden = !open;
    if (open && !views.some((view) => view.tab.className === 'on')) select(views[0]);
    drawer.onToggle(open);
  };
  return drawer;
};
if (friend && friend.panels) {
  // Our frames' messages stop here, before the game's own listeners.
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'manfred:panel:to-game') return;
    for (const [panelId, frame] of panelFrames) {
      if (frame.contentWindow !== event.source || data.panelId !== panelId) continue;
      event.stopImmediatePropagation();
      try { const payload = plainPayload(data.payload); if (payload !== undefined) deliverPanel(panelId, payload); } catch {}
    }
  }, true);
  window.__OHMYGAME_PANEL_EMIT__ = (panelId, payload) => {
    const frame = panelFrames.get(panelId);
    if (!frame || !frame.contentWindow) return;
    try { const plain = plainPayload(payload); if (plain !== undefined) frame.contentWindow.postMessage({ type: 'manfred:panel:from-game', panelId, payload: plain }, '*'); } catch {}
  };
}
if (friend && (friend.feedback !== false || friend.tuning || friend.panels)) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', friendButton, { once: true }); else friendButton();
}
if (!friend) {
  window.__OHMYGAME_PANEL_EMIT__ = (panelId, payload) => {
    if (typeof panelId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(panelId)) return;
    try {
      const json = JSON.stringify(payload ?? null);
      if (!json || json.length > 32_000) return;
      send({ type: 'panel', panel: { id: panelId, payload: JSON.parse(json) } });
    } catch {}
  };
}
window.addEventListener('pagehide', () => reloadEvents?.close());
const text = (error) => String(error?.stack || error?.message || error || 'Unknown preview error').slice(0, limit);
window.addEventListener('error', (event) => {
  if (event.message) send({ type: 'diagnostic', diagnostic: { kind: 'runtime', message: text(event.error || event.message) } });
}, true);
window.addEventListener('unhandledrejection', (event) => send({ type: 'diagnostic', diagnostic: { kind: 'runtime', message: text(event.reason) } }));
const connectVite = () => {
if (document.querySelector('script[src*="/@vite/client"]')) {
  import('/@vite/client').then(({ createHotContext }) => {
    const hot = createHotContext(${JSON.stringify(BRIDGE_PATH)});
    hot.on('vite:error', (event) => send({ type: 'diagnostic', diagnostic: { kind: 'compile', message: text(event.err) } }));
    hot.on('vite:afterUpdate', () => send({ type: 'diagnostic', diagnostic: null }));
    hot.on('vite:beforeFullReload', keepPlace);
  }).catch(() => {});
}
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', connectVite, { once: true }); else connectVite();
})();
`;
}
