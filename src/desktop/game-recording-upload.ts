import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { gameRecordingFileName, type GameRecordingSaved } from "../shared/game-recording.js";
import type { GameRecordingFile } from "./game-recorder.js";

/** Saves a finished recording to the Library through the daemon. */
export async function uploadGameRecording(file: GameRecordingFile, daemon: { url: string; token?: string }): Promise<GameRecordingSaved> {
  const name = gameRecordingFileName(file.title, new Date(), file.extension);
  const query = new URLSearchParams({ name, mediaType: file.mediaType, duration: file.duration.toFixed(3), saved: "true" });
  const response = await fetch(`${daemon.url}/library/assets/upload?${query}`, {
    method: "POST",
    headers: { ...(daemon.token ? { authorization: `Bearer ${daemon.token}` } : {}), "content-type": "application/octet-stream" },
    body: Readable.toWeb(createReadStream(file.path)) as ReadableStream,
    duplex: "half",
  } as RequestInit);
  const asset = await response.json().catch(() => undefined) as { id?: string; error?: string; message?: string } | undefined;
  if (!response.ok || !asset?.id) throw new Error(asset?.message ?? asset?.error ?? "The recording could not be saved to the Library.");
  return { assetId: asset.id, name, duration: file.duration, bytes: file.bytes };
}
