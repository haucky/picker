// Method calls across postMessage (the page and the model worker). One side serves an object; the other calls its
// methods and gets promises. Functions among the arguments (or as values of an options object) are passed as
// callbacks: the serving side can call them, and gets back what they return (awaited, if it's a promise).
// Arguments and results are structured-cloned, so a typed array that is a view of a bigger buffer copies all of
// that buffer: slice it first (see own()).
const CB = "\u0000cb"; // marks a callback among the arguments: { [CB]: id }
const isPlain = (v) => !!v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const toError = (e) => (e instanceof Error ? { name: e.name, message: e.message, stack: e.stack } : { name: "Error", message: String(e) });
const fromError = (e) => Object.assign(new Error(e.message), { name: e.name, stack: e.stack });
/** A typed array that owns its whole buffer (a copy if it's a view of a bigger one), so posting it copies no more. */
export function own(a) {
    return a.byteOffset === 0 && a.byteLength === a.buffer.byteLength ? a : a.slice();
}
class Peer {
    ep;
    next = 1;
    /** our outstanding calls and callback calls: id -> [resolve, reject] */
    waiting = new Map();
    /** callbacks we passed, by id */
    callbacks = new Map();
    constructor(ep, target) {
        this.ep = ep;
        ep.addEventListener("message", (e) => {
            const m = e.data;
            if (m.t === "ret") {
                const w = this.waiting.get(m.id);
                this.waiting.delete(m.id);
                if (w)
                    (m.ok ? w[0](m.value) : w[1](fromError(m.value)));
            }
            else if (m.t === "cb") {
                this.answer(m.id, () => this.callbacks.get(m.cb)(...m.args));
            }
            else if (m.t === "call" && target) {
                const fn = target[m.method];
                this.answer(m.id, () => fn.apply(target, m.args.map((a) => this.decode(a))));
            }
        });
    }
    async answer(id, run) {
        try {
            this.ep.postMessage({ t: "ret", id, ok: true, value: await run() });
        }
        catch (e) {
            this.ep.postMessage({ t: "ret", id, ok: false, value: toError(e) });
        }
    }
    request(msg) {
        const id = this.next++;
        return new Promise((res, rej) => {
            this.waiting.set(id, [res, rej]);
            this.ep.postMessage({ ...msg, id });
        });
    }
    /** Our side of a call: functions become callback ids (dropped once the call returns). */
    call(method, args) {
        const ids = [];
        const enc = (v) => {
            if (typeof v !== "function")
                return v;
            const id = this.next++;
            this.callbacks.set(id, v);
            ids.push(id);
            return { [CB]: id };
        };
        const out = args.map((a) => (isPlain(a) ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, enc(v)])) : enc(a)));
        return this.request({ t: "call", method, args: out }).finally(() => ids.forEach((id) => this.callbacks.delete(id)));
    }
    /** Their side of a call: callback ids become functions that call back. */
    decode(a) {
        const dec = (v) => (isPlain(v) && CB in v ? (...args) => this.request({ t: "cb", cb: v[CB], args }) : v);
        return isPlain(a) && !(CB in a) ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, dec(v)])) : dec(a);
    }
}
/** Serve `target`'s methods to the other end of `ep`. */
export function serve(ep, target) { new Peer(ep, target); }
/** Call the methods served at the other end of `ep`. */
export function connect(ep) {
    const peer = new Peer(ep);
    return new Proxy({}, {
        get: (_, k) => (k === "then" || typeof k !== "string" ? undefined : (...a) => peer.call(k, a)),
    });
}
