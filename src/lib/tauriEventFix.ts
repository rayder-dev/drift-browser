// Makes Tauri's event unlisten safe against a listener that has not finished
// registering. Imported first by every page entry point.
//
// In the bundled Tauri (2.11) `unlisten` first runs this in the page:
//
//   unregisterCallback(listeners[eventId].handlerId)
//
// and only then asks Rust to drop the listener. The page-side entry is
// written by a script Rust evaluates for `listen`, which can run after
// `listen` has already resolved -- so a React effect that subscribes and is
// cleaned up again straight away (its dependencies changed) hits
// `listeners[eventId]` as undefined, throws "Cannot read properties of
// undefined (reading 'handlerId')", and never reaches the Rust half. That
// listener then lives for the rest of the session and fires alongside its
// replacement: one click on "Duplicate tab" or "Open in incognito tab" opened
// two or three tabs, one per listener that had leaked. Tauri 2.12 guards the
// lookup; this does the same until the dependency is updated.

interface EventPluginInternals {
  unregisterListener: (event: string, eventId: number) => void;
}

const internals = (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__?: EventPluginInternals })
  .__TAURI_EVENT_PLUGIN_INTERNALS__;

if (internals && typeof internals.unregisterListener === "function") {
  const original = internals.unregisterListener;
  try {
    internals.unregisterListener = (event, eventId) => {
      try {
        original(event, eventId);
      } catch {
        // Not registered on this side yet: nothing to remove here, and the
        // Rust half -- the one that decides who receives events -- is
        // removed next regardless.
      }
    };
  } catch {
    // A frozen internals object: nothing to patch, nothing to break.
  }
}

export {};
