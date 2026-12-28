// The only way this app starts a worker.
//
// The page's Content Security Policy stops the page from reaching other sites. A
// worker started from its own address does not take that policy over: it follows the
// headers its script came with, and a static host such as GitHub Pages sends none. So
// SQL and Python, which run what the user types, could reach any address.
//
// A worker started from a blob does take over the policy of the page that made it.
// Hence this small script, which only loads the real one.
//
// `Worker` is taken away inside, because code in there could otherwise start a second
// worker from an address, and that one would be outside the policy again. `caches` goes
// too: it holds the app's own saved pages, and a page swapped there for one without the
// policy would be served on the next visit. Nothing the app runs in a worker needs either.

const seal = "for (const name of ['Worker', 'SharedWorker', 'caches']) for (let o = self; o; o = Object.getPrototypeOf(o)) delete o[name];";

export function sealedWorker(url: string, type: WorkerType): Worker {
  const from = JSON.stringify(new URL(url, document.baseURI).href);
  // An import runs before the lines around it, and messages wait for them all.
  const code = type === 'module' ? `import ${from};\n${seal}` : `${seal}\nimportScripts(${from});`;
  const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const worker = new Worker(blob, { type });
  // The address is read when the worker starts, which may be after this returns.
  setTimeout(() => URL.revokeObjectURL(blob), 60_000);
  return worker;
}
