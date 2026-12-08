/**
 * The playtest host on this computer, for trying a link before it is on the internet:
 *
 *   PLAYTEST_HOST_KEY=<at least 16 characters> node --import tsx src/playtest-host/local.ts
 *
 * It keeps its files in `PLAYTEST_HOST_DIR` (default `.runtime/playtest-host`) and listens on
 * `PLAYTEST_HOST_PORT` (default 43190) at `PLAYTEST_HOST_ADDRESS` (default 127.0.0.1; 0.0.0.0
 * lets a phone on the same Wi-Fi play).
 */
import { createServer } from "node:http";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { handle, type HostBucket } from "./worker.js";

/** A bucket in a folder: each key is a file, with `/` in the key as folders. */
export function folderBucket(root: string): HostBucket {
  const file = (key: string) => path.join(root, ...key.split("/"));
  async function walk(directory: string, prefix: string, found: { key: string; size: number; uploaded: Date }[]): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const key = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), `${key}/`, found);
      else {
        const info = await stat(path.join(directory, entry.name));
        found.push({ key, size: info.size, uploaded: info.mtime });
      }
    }
  }
  return {
    async get(key) {
      try {
        const data = await readFile(file(key));
        return { size: data.byteLength, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer };
      } catch {
        return null;
      }
    },
    async put(key, value) {
      await mkdir(path.dirname(file(key)), { recursive: true });
      await writeFile(file(key), typeof value === "string" ? value : Buffer.from(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer()));
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) await rm(file(key), { force: true });
    },
    async list({ prefix, limit = 1_000 }) {
      const found: { key: string; size: number; uploaded: Date }[] = [];
      await walk(root, "", found);
      const objects = found.filter((object) => object.key.startsWith(prefix)).sort((a, b) => a.key.localeCompare(b.key));
      // Deleting what a page lists and listing again reaches the rest, as the host does.
      return { objects: objects.slice(0, limit), truncated: objects.length > limit, cursor: undefined };
    },
  };
}

export function startLocalHost(options: { directory: string; key: string; port: number; address: string }) {
  const bucket = folderBucket(options.directory);
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk as Buffer));
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) if (typeof value === "string") headers.set(name, value);
      const method = incoming.method ?? "GET";
      const request = new Request(`http://${incoming.headers.host ?? "localhost"}${incoming.url ?? "/"}`, {
        method,
        headers,
        ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
      });
      const response = await handle(request, { BUCKET: bucket, ADMIN_KEY: options.key });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    });
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.address, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : options.port;
      resolve({ url: `http://${options.address === "0.0.0.0" ? "localhost" : options.address}:${port}`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = process.env.PLAYTEST_HOST_KEY ?? "";
  if (key.length < 16) {
    console.error("Set PLAYTEST_HOST_KEY to a key of at least 16 characters.");
    process.exit(1);
  }
  const host = await startLocalHost({
    directory: path.resolve(process.env.PLAYTEST_HOST_DIR ?? ".runtime/playtest-host"),
    key,
    port: Number(process.env.PLAYTEST_HOST_PORT ?? 43190),
    address: process.env.PLAYTEST_HOST_ADDRESS ?? "127.0.0.1",
  });
  console.log(`Playtest host: ${host.url}`);
}
