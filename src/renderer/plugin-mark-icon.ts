import { useEffect, useState } from "react";
import { MODELS_CHANGED_EVENT, readPluginAgentIcon, readPluginProviderIcon } from "./api.js";

// A plugin's model provider or agent can bring its own icon. Each is read once
// and kept as an object URL, as the model menu shows the same marks many
// times; a change to the models or agents reads them again.
interface IconEntry {
  promise: Promise<string | null>;
  url?: string | null;
  users: number;
  stale: boolean;
  revoked: boolean;
}

const MAX_CACHED_ICONS = 64;
const icons = new Map<string, IconEntry>();
let listening = false;

function maybeRevoke(entry: IconEntry): void {
  if (!entry.stale || entry.users > 0 || entry.revoked || !entry.url) return;
  entry.revoked = true;
  URL.revokeObjectURL(entry.url);
  entry.url = null;
}

function invalidate(entry: IconEntry): void {
  entry.stale = true;
  maybeRevoke(entry);
}

/** Whether an id is a plugin's provider (`plugin.<publisher>.<name>.<id>`) or agent (`agent.<publisher>.<name>.<id>`). */
export function isPluginMarkId(id: string | undefined): id is string {
  return Boolean(id?.startsWith("plugin.") || id?.startsWith("agent."));
}

/** A plugin provider's or agent's icon as an object URL: undefined while it loads, null without one. */
export function usePluginIcon(id: string | undefined, revision = ""): string | null | undefined {
  const key = id ? `${id}\n${revision}` : undefined;
  const [url, setUrl] = useState<{ key: string; url: string | null }>();
  useEffect(() => {
    if (!key || !id) return;
    if (!listening) {
      listening = true;
      window.addEventListener(MODELS_CHANGED_EVENT, () => {
        for (const entry of icons.values()) invalidate(entry);
        icons.clear();
      });
    }
    let entry = icons.get(key);
    if (!entry) {
      const created: IconEntry = {
        promise: Promise.resolve(null),
        users: 0,
        stale: false,
        revoked: false,
      };
      created.promise = (id.startsWith("agent.") ? readPluginAgentIcon(id) : readPluginProviderIcon(id)).then(
        (blob) => {
          const objectUrl = URL.createObjectURL(blob);
          created.url = objectUrl;
          maybeRevoke(created);
          return created.revoked ? null : objectUrl;
        },
        () => {
          created.url = null;
          return null;
        },
      );
      icons.set(key, created);
      while (icons.size > MAX_CACHED_ICONS) {
        const oldestKey = icons.keys().next().value!;
        const oldest = icons.get(oldestKey);
        icons.delete(oldestKey);
        if (oldest) invalidate(oldest);
      }
      entry = created;
    } else {
      icons.delete(key);
      icons.set(key, entry);
    }
    const active = entry;
    active.users += 1;
    let live = true;
    void active.promise.then((next) => { if (live) setUrl({ key, url: next }); });
    return () => {
      live = false;
      active.users = Math.max(0, active.users - 1);
      maybeRevoke(active);
    };
  }, [key]);
  return !key ? null : url?.key === key ? url.url : undefined;
}
