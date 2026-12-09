// The models themselves: the speech model and the voice model, run wherever this module is loaded (the model worker,
// or the page when a worker can't use the GPU). engine.ts is the page's way in; every method here takes and returns
// plain data or callbacks, so it can be called across postMessage.
import { usage, resetGpuPeak, trackRuns } from "./usage.js"; // first: it counts GPU buffers as they are made
import { Transcriber } from "./asr.js";
import { VoiceModel } from "./speaker.js";
export class ModelHost {
    speech;
    voice;
    /** Whether WebGPU works here (it may not in a worker). */
    async gpu() {
        return !!(globalThis.navigator?.gpu && (await navigator.gpu.requestAdapter().catch(() => null)));
    }
    async loadSpeech(o) {
        const t = await Transcriber.load(o);
        trackRuns(t, "transcribeChunkNow");
        this.speech = t;
        return {
            device: t.device, decoderDevice: t.decoderDevice, encoderFile: t.encoderFile, customDecoder: !!t.gpuDecoder,
            manifest: t.manifest, source: t.source, persisted: t.persisted, loadMs: t.loadMs, initMs: t.initMs, encoderError: t.encoderError, decoderError: t.decoderError,
        };
    }
    transcribe(audio, { onSegment, onToken, ...o }) {
        let sent = false;
        const all = (segs) => (sent ? undefined : ((sent = true), segs.slice()));
        return this.speech.transcribe(audio, {
            ...o,
            onSegment: onSegment && ((seg, segs) => onSegment(seg, segs.indexOf(seg), all(segs))),
            onToken: onToken && ((segs, partial) => onToken(partial, all(segs))),
        });
    }
    transcribeChunk(audio, o) { return this.speech.transcribeChunk(audio, o); }
    /** For the benchmark: decode with ONNX Runtime's decoder (loaded with loadOrtDecoder) instead of the hand-written one. */
    useOrtDecoder(on) { this.speech.useOrtDecoder = on; }
    async loadOrtDecoder(onProgress) { await this.speech.loadOrtDecoder(onProgress); }
    async loadVoice(url, o) {
        if (this.voice)
            return;
        const v = await VoiceModel.load(url, o);
        trackRuns(v.session, "run");
        this.voice = v;
    }
    /** A voice print, and the model's own time for it. */
    async embed(audio) {
        const print = await this.voice.embed(audio);
        return { print, ms: this.voice.lastRunMs || 0 };
    }
    usage() { return usage(); }
    resetGpuPeak() { resetGpuPeak(); }
}
