// This script runs only inside the native-smoke build's isolated WKWebView.
(async () => {
  const { invoke } = window.__TAURI_INTERNALS__;
  const complete = payload => invoke('plugin:event|emit_to', {
    target: { kind: 'WebviewWindow', label: 'main' }, event: 'melly-smoke-finished', payload,
  });
  try {
    await complete({ ok: true });
  } catch (error) {
    await complete({ ok: false, error: String(error) });
  }
})();
