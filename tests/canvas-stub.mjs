/**
 * The canvas renderer in the node tests: just enough of a browser for display/outside.js to
 * import and draw — a 2D context whose every method does nothing (the drawing is not looked
 * at; what is checked is the face list it sorts, display/sort-check.js), and the globals the
 * modules touch at import or while drawing (Image, Path2D, document, localStorage, …).
 * Install before importing any display module:
 *
 *   import { installCanvasStubs, stubCanvas } from './canvas-stub.mjs';
 *   installCanvasStubs();
 *   const O = await import('../display/outside.js');
 *   O.drawAircraft(stubCanvas(960, 540), { mode: 2, az: 0, el: 0 });
 */

/** a 2D context that records nothing: methods no-ops, create* return stubs, properties settable */
function stubContext(canvas) {
  const own = { canvas };
  return new Proxy(own, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k !== 'string') return undefined;
      if (k.startsWith('create')) return () => ({ addColorStop() {} });
      if (k === 'measureText') return () => ({ width: 0 });
      if (k === 'getImageData') return (x, y, w, h) => ({ data: new Uint8ClampedArray(4 * (w || 1) * (h || 1)) });
      if (k === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}

/** a canvas of w × h device pixels (devicePixelRatio is 1 here) */
export function stubCanvas(w = 960, h = 540) {
  const c = { width: w, height: h, offsetWidth: w, offsetHeight: h, style: {}, classList: { add() {}, remove() {}, toggle() {} } };
  const ctx = stubContext(c);
  c.getContext = () => ctx;
  return c;
}

let installed = false;
export function installCanvasStubs() {
  if (installed) return;
  installed = true;
  const g = globalThis;
  g.devicePixelRatio = 1;
  g.window ??= g;
  g.Image ??= class { set src(_) {} };
  g.Path2D ??= class { addPath() {} };
  /* Node 25 has a localStorage of its own, unusable without --localstorage-file: replaced */
  Object.defineProperty(g, 'localStorage', { value: { getItem: () => null, setItem() {}, removeItem() {} }, configurable: true, writable: true });
  g.requestAnimationFrame ??= () => 0;
  g.addEventListener ??= () => {};
  g.document ??= {
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
    createElement: () => stubCanvas(64, 64), addEventListener() {},
    body: { classList: { add() {}, remove() {}, contains: () => false, toggle() {} } },
  };
}
