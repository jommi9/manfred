import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { MIME } from "./preview-static.js";

const EXTRA_MIME: Record<string, string> = {
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

/**
 * Strips the browser renderer's `/api` prefix so built web pages served from
 * the daemon hit the same routes that Vite's dev proxy forwards to.
 */
export function rewriteWebApiUrl(url: string): string {
  if (url === "/api") return "/";
  if (url.startsWith("/api/")) return url.slice(4);
  if (url.startsWith("/api?")) return `/${url.slice(4)}`;
  return url;
}

/**
 * Serves the pre-built renderer (`dist/renderer`) directly from the Fastify
 * daemon so Manfred can run in an existing browser with no Electron or Vite.
 */
export function registerWebRendererRoutes(
  app: FastifyInstance,
  directory: string,
): void {
  const rootPromise = realpath(directory);

  const sendFile = async (
    relativePath: string,
    reply: FastifyReply,
    immutable: boolean,
  ) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(relativePath);
    } catch {
      return reply.code(400).send({ error: "Invalid asset path" });
    }
    const clean = decoded.replace(/^\/+/, "");
    const parts = clean.split("/");
    if (!clean || parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) {
      return reply.code(404).send({ error: "Not found" });
    }
    try {
      const root = await rootPromise;
      const target = await realpath(path.join(root, clean));
      const relative = path.relative(root, target);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        return reply.code(403).send({ error: "Forbidden" });
      }
      const info = await stat(target);
      if (!info.isFile()) return reply.code(404).send({ error: "Not found" });
      const ext = path.extname(target).toLowerCase();
      const contentType = MIME[ext] ?? EXTRA_MIME[ext] ?? "application/octet-stream";
      reply.header("content-type", contentType);
      reply.header("content-length", String(info.size));
      reply.header(
        "cache-control",
        immutable ? "public, max-age=31536000, immutable" : "no-cache",
      );
      return reply.send(createReadStream(target));
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return reply.code(404).send({ error: "Not found" });
      }
      throw cause;
    }
  };

  app.get("/", (_request, reply) => sendFile("index.html", reply, false));
  app.get("/index.html", (_request, reply) => sendFile("index.html", reply, false));
  app.get("/web-game-host.html", (_request, reply) => sendFile("web-game-host.html", reply, false));
  app.get("/game-recorder.html", (_request, reply) => sendFile("game-recorder.html", reply, false));
  app.get<{ Params: { "*": string } }>("/assets/*", (request, reply) =>
    sendFile(`assets/${request.params["*"]}`, reply, true),
  );
}
