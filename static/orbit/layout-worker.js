/* The trusted preview embeds layout.js before this worker handler. */
if (!globalThis.Orbit?.optimize) importScripts('layout.js');

self.onmessage = ({data}) => {
  const {requestId, graph, settings, current} = data;
  try {
    self.postMessage({requestId, result: globalThis.Orbit.optimize(graph, settings, current)});
  } catch (error) {
    self.postMessage({requestId, error: String(error.message || error)});
  }
};
