import { expect, type Page } from "@playwright/test";

/** All lazy syntax surfaces must run without workers, WASM, or unbounded language catalogs. */
export async function guardPierreRuntime(page: Page) {
  const failures: string[] = [];
  const workers: string[] = [];
  const requests: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("worker", (worker) => workers.push(worker.url()));
  page.on("request", (request) => requests.push(request.url()));
  await page.addInitScript(`
    window.pierreViolations = [];
    window.pierreForbidden = [];
    const forbid = (owner, name) => {
      if (!owner[name]) return;
      owner[name] = new Proxy(owner[name], {
        apply() { window.pierreForbidden.push(name); throw new Error(name + ' forbidden'); },
        construct() { window.pierreForbidden.push(name); throw new Error(name + ' forbidden'); }
      });
    };
    ['Module', 'compile', 'compileStreaming', 'instantiate', 'instantiateStreaming']
      .forEach(name => forbid(WebAssembly, name));
    ['Worker', 'SharedWorker'].forEach(name => forbid(window, name));
    forbid(URL, 'createObjectURL');
    document.addEventListener('securitypolicyviolation', event => {
      window.pierreViolations.push(event.violatedDirective + ': ' + event.blockedURI);
    });
  `);
  return {
    requests,
    async assertSafe() {
      expect(await page.evaluate("window.pierreViolations")).toEqual([]);
      expect(await page.evaluate("window.pierreForbidden")).toEqual([]);
      expect(workers).toEqual([]);
      expect(failures).toEqual([]);
      expect(requests.filter((url) => /engine-oniguruma|\/wasm-|\/langs-|\/themes-/.test(url))).toEqual([]);
    },
  };
}
