import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { warmStore } from "./store/warm.js";
import { realtimeModel } from "./voice/session.js";
import { restoreSavedDataset } from "./engine/saved-dataset.js";

const port = Number(process.env.PORT) || 4800;
// Restore the data set last chosen in the app (POST /api/dataset saves it), unless the environment pins one.
restoreSavedDataset();
// Loopback only: this server mints sessions with the user's own login.
serve({ fetch: createApp().fetch, port, hostname: "127.0.0.1" }, (info) => {
  console.log(`VERA server on http://127.0.0.1:${info.port} (realtime model ${realtimeModel()})`);
  // warm the canonical store in the background so the first question doesn't pay the cold load
  void warmStore().then((s) => console.log(`VERA store ${s.state} via ${s.via} in ${s.readyMs} ms${s.error ? `: ${s.error}` : ""}`));
});
