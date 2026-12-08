/**
 * VERA, the workspace: the shell (rail, ⌘K, theme) around Ask VERA, Dashboards, Review, Records,
 * Sources and Settings. `?demo=mock` replays recorded real results with a simulated voice.
 */
import { RouterProvider } from "react-router-dom";
import { router } from "./router";
import { VoiceProvider } from "./voice/VoiceProvider";

export function App() {
  return (
    <VoiceProvider>
      <RouterProvider router={router} />
    </VoiceProvider>
  );
}
