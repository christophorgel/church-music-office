// src/components/PracticePlayer.js
// Choir practice-track player: parses MusicXML and plays it back per voice
// (soprano/alto/tenor/bass) with mute/solo, play/stop and tempo control.
// Sound is produced via a vocal soundfont (choir "aah"/"ooh") — not a MIDI beep.
//
// Public API:
//   openPracticePlayer({ url?, xmlString?, title?, fileName? })
//     - url:       fetch the MusicXML from this URL (e.g. an archive download link)
//     - xmlString: raw MusicXML text (alternative to url, used by the test page)
//
// Reads MusicXML (.musicxml/.xml, compressed .mxl) and MIDI (.mid) and plays it back per voice.
//
// Dependencies (all local, no CDN):
//   - /src/vendor/WebAudioFontPlayer.js     (sets window.WebAudioFontPlayer)
//   - /src/vendor/Midi.js                    (@tonejs/midi, sets window.Midi — only for .mid)
//   - /assets/soundfonts/waf/<preset>.js    (WebAudioFont multi-sampled choir presets)

import { escapeHtml } from '/src/core/utils.js';
import { logger } from '/src/core/logger.js';
import { bindEscapeClose } from '/src/components/modal-manager.js';

const WAF_LIB = '/src/vendor/WebAudioFontPlayer.js';
const MIDI_LIB = '/src/vendor/Midi.js';
const WAF_DIR = '/assets/soundfonts/waf';

// Real, multi-sampled timbres (each is a different soundfont's choir; plus a piano).
const TIMBRES = [
    { id: 'jclive_aah', label: 'Choir “Aah” (bright)', varName: '_tone_0520_JCLive_sf2_file',        file: '0520_JCLive_sf2_file.js' },
    { id: 'gus_aah',    label: 'Choir “Aah” (warm)',   varName: '_tone_0520_GeneralUserGS_sf2_file', file: '0520_GeneralUserGS_sf2_file.js' },
    { id: 'fluid_aah',  label: 'Choir “Aah” (soft)',   varName: '_tone_0520_FluidR3_GM_sf2_file',    file: '0520_FluidR3_GM_sf2_file.js' },
    { id: 'jclive_ooh', label: 'Voice “Ooh”',          varName: '_tone_0530_JCLive_sf2_file',        file: '0530_JCLive_sf2_file.js' },
    { id: 'piano',      label: 'Piano',                varName: '_tone_0000_JCLive_sf2_file',        file: '0000_JCLive_sf2_file.js' },
    { id: 'strings',    label: 'String Ensemble',      varName: '_tone_0480_JCLive_sf2_file',        file: '0480_JCLive_sf2_file.js' },
];

// Voice colour palette (assigned in document order).
const VOICE_COLORS = ['#6d2d87', '#1e7fbf', '#2e9e5b', '#c0392b', '#d49a00', '#16a085', '#8e44ad', '#e67e22'];

// ---------------------------------------------------------------------------
// Library / preset / stylesheet loading
// ---------------------------------------------------------------------------

let wafLibPromise = null;
function ensureWafPlayer() {
    if (window.__practicePlayer) return Promise.resolve(window.__practicePlayer);
    if (wafLibPromise) return wafLibPromise;
    const make = () => (window.__practicePlayer = new window.WebAudioFontPlayer());
    wafLibPromise = new Promise((resolve, reject) => {
        if (window.WebAudioFontPlayer) return resolve(make());
        const s = document.createElement('script');
        s.src = WAF_LIB;
        s.onload = () => window.WebAudioFontPlayer ? resolve(make()) : reject(new Error('WebAudioFontPlayer global missing'));
        s.onerror = () => reject(new Error('Could not load the audio library'));
        document.head.appendChild(s);
    });
    return wafLibPromise;
}

// Inject a preset script (sets window[varName]) and decode its samples once.
const presetPromises = {};
function loadPreset(player, ac, timbre) {
    if (presetPromises[timbre.id]) return presetPromises[timbre.id];
    presetPromises[timbre.id] = new Promise((resolve, reject) => {
        player.loader.startLoad(ac, `${WAF_DIR}/${timbre.file}`, timbre.varName);
        player.loader.waitLoad(() => {
            const preset = window[timbre.varName];
            preset ? resolve(preset) : reject(new Error('Could not load the sound'));
        });
    });
    return presetPromises[timbre.id];
}

// Generated church-style impulse response for a convolution reverb (no asset needed).
function makeImpulseResponse(ac, seconds, decay) {
    const rate = ac.sampleRate;
    const len = Math.max(1, Math.floor(rate * seconds));
    const buf = ac.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
}

function ensureStyles() {
    if (document.getElementById('practice-player-css')) return;
    const link = document.createElement('link');
    link.id = 'practice-player-css';
    link.rel = 'stylesheet';
    link.href = '/src/components/PracticePlayer.css';
    document.head.appendChild(link);
}

let midiLibPromise = null;
function ensureMidiLib() {
    if (window.Midi) return Promise.resolve(window.Midi);
    if (midiLibPromise) return midiLibPromise;
    midiLibPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = MIDI_LIB;
        s.onload = () => window.Midi ? resolve(window.Midi) : reject(new Error('Midi global missing'));
        s.onerror = () => reject(new Error('Could not load the MIDI library'));
        document.head.appendChild(s);
    });
    return midiLibPromise;
}

// ---------------------------------------------------------------------------
// MIDI parsing (.mid)  ->  { voices, duration, tempo, warnings }
// Each track becomes a voice; a track carrying several channels is split per channel.
// ---------------------------------------------------------------------------

function parseMidi(arrayBuffer) {
    const warnings = [];
    const midi = new window.Midi(arrayBuffer);
    const tempo = Math.round((midi.header.tempos[0] && midi.header.tempos[0].bpm) || 120);
    const voices = [];
    let duration = 0;
    let colorIdx = 0;

    midi.tracks.forEach((track, ti) => {
        if (!track.notes.length) return;
        const byChannel = {};
        for (const n of track.notes) {
            const ch = (n.channel != null ? n.channel : (track.channel != null ? track.channel : 0));
            (byChannel[ch] = byChannel[ch] || []).push(n);
        }
        const channels = Object.keys(byChannel);
        const baseName = track.name || (track.instrument && track.instrument.name) || `Track ${ti + 1}`;
        for (const ch of channels) {
            const notes = byChannel[ch].map(n => {
                const end = n.time + n.duration;
                if (end > duration) duration = end;
                return { midi: n.midi, start: n.time, duration: Math.max(0.05, n.duration) };
            }).sort((a, b) => a.start - b.start);
            voices.push({
                id: `t${ti}c${ch}`,
                name: channels.length > 1 ? `${baseName} (Ch ${ch})` : baseName,
                color: VOICE_COLORS[colorIdx++ % VOICE_COLORS.length],
                notes,
            });
        }
    });

    if (!voices.length) warnings.push('No playable notes found.');
    return { voices, duration, tempo, warnings };
}

// ---------------------------------------------------------------------------
// MusicXML parsing  ->  { voices, duration, tempo, warnings }
// ---------------------------------------------------------------------------

const STEP_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function pitchToMidi(pitchEl) {
    const step = textOf(pitchEl, 'step');
    if (!step) return null;
    const octave = parseInt(textOf(pitchEl, 'octave') || '4', 10);
    const alter = parseInt(textOf(pitchEl, 'alter') || '0', 10);
    return 12 * (octave + 1) + STEP_SEMITONE[step] + alter;
}

function textOf(parent, tag) {
    if (!parent) return null;
    const el = parent.getElementsByTagName(tag)[0];
    return el ? el.textContent.trim() : null;
}

// Convert a <metronome> element into a quarter-note BPM.
function metronomeToBpm(dirType) {
    const beatUnit = textOf(dirType, 'beat-unit');
    const perMinute = parseFloat(textOf(dirType, 'per-minute'));
    if (!beatUnit || !perMinute) return null;
    const unitInQuarters = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 }[beatUnit] || 1;
    const dotted = dirType.getElementsByTagName('beat-unit-dot').length > 0 ? 1.5 : 1;
    return perMinute * unitInQuarters * dotted;
}

function parseMusicXML(xmlText) {
    const warnings = [];
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) {
        throw new Error('Could not read the MusicXML file (invalid XML).');
    }
    if (!doc.getElementsByTagName('score-partwise').length) {
        if (doc.getElementsByTagName('score-timewise').length) {
            throw new Error('Timewise MusicXML is not supported yet — please export as partwise.');
        }
        throw new Error('No MusicXML score found.');
    }

    // Part id -> display name
    const partNames = {};
    for (const sp of doc.getElementsByTagName('score-part')) {
        partNames[sp.getAttribute('id')] = (textOf(sp, 'part-name') || sp.getAttribute('id')).trim();
    }

    const tempoMap = {};            // quarterPos -> bpm
    const voiceNotes = {};          // voiceKey -> [{ midi, qStart, qDur }]
    const voiceMeta = {};           // voiceKey -> { partId, partName, voice }

    const parts = doc.getElementsByTagName('part');
    for (const part of parts) {
        const partId = part.getAttribute('id');
        const partName = partNames[partId] || partId;
        let divisions = 1;
        let globalQ = 0;            // cumulative quarter-note position at measure start
        const openTies = {};        // voiceKey -> { midi -> noteObj awaiting tie-stop }

        for (const measure of part.getElementsByTagName('measure')) {
            let t = 0;              // divisions cursor within the measure
            let measureMaxT = 0;
            let prevStart = 0;      // start (divisions) of last non-chord note, for chords

            for (const node of measure.children) {
                const tag = node.tagName;

                if (tag === 'attributes') {
                    const d = textOf(node, 'divisions');
                    if (d) divisions = parseInt(d, 10) || divisions;
                } else if (tag === 'direction') {
                    const sound = node.getElementsByTagName('sound')[0];
                    let bpm = sound ? parseFloat(sound.getAttribute('tempo')) : NaN;
                    if (!bpm) {
                        const m = node.getElementsByTagName('metronome')[0];
                        if (m) bpm = metronomeToBpm(m);
                    }
                    if (bpm) tempoMap[round(globalQ + t / divisions)] = bpm;
                } else if (tag === 'sound') {
                    const bpm = parseFloat(node.getAttribute('tempo'));
                    if (bpm) tempoMap[round(globalQ + t / divisions)] = bpm;
                } else if (tag === 'backup') {
                    t -= parseInt(textOf(node, 'duration') || '0', 10);
                } else if (tag === 'forward') {
                    t += parseInt(textOf(node, 'duration') || '0', 10);
                    measureMaxT = Math.max(measureMaxT, t);
                } else if (tag === 'note') {
                    const dur = parseInt(textOf(node, 'duration') || '0', 10);
                    const isChord = node.getElementsByTagName('chord').length > 0;
                    const isGrace = node.getElementsByTagName('grace').length > 0;
                    const isRest = node.getElementsByTagName('rest').length > 0;
                    const pitchEl = node.getElementsByTagName('pitch')[0];
                    const unplayable = node.getElementsByTagName('unpitched').length > 0
                        || node.getElementsByTagName('cue').length > 0;

                    const startDiv = isChord ? prevStart : t;
                    if (isGrace) continue;                 // grace notes: no duration, skip

                    if (pitchEl && !isRest && !unplayable) {
                        const midi = pitchToMidi(pitchEl);
                        const voice = textOf(node, 'voice') || '1';
                        const voiceKey = partId + '|' + voice;
                        if (!voiceNotes[voiceKey]) {
                            voiceNotes[voiceKey] = [];
                            voiceMeta[voiceKey] = { partId, partName, voice };
                        }
                        const qStart = globalQ + startDiv / divisions;
                        const qDur = dur / divisions;

                        const ties = tieTypes(node);
                        const open = openTies[voiceKey] || (openTies[voiceKey] = {});
                        if (ties.stop && open[midi]) {
                            open[midi].qDur += qDur;       // extend the tied note
                            if (!ties.start) delete open[midi];
                        } else {
                            const noteObj = { midi, qStart, qDur };
                            voiceNotes[voiceKey].push(noteObj);
                            if (ties.start) open[midi] = noteObj;
                        }
                    }

                    if (!isChord) {
                        prevStart = startDiv;
                        t += dur;
                        measureMaxT = Math.max(measureMaxT, t);
                    }
                }
            }
            globalQ += measureMaxT / divisions;
        }
    }

    // Build the tempo timeline and convert quarter positions to seconds.
    const qToSec = makeQToSec(tempoMap);

    const voices = [];
    let totalDuration = 0;
    let colorIdx = 0;
    // Stable ordering: by part document order, then voice number.
    const keys = Object.keys(voiceNotes).sort((a, b) => {
        const ma = voiceMeta[a], mb = voiceMeta[b];
        if (ma.partId !== mb.partId) return ma.partId < mb.partId ? -1 : 1;
        return parseInt(ma.voice, 10) - parseInt(mb.voice, 10);
    });
    const voicesPerPart = {};
    keys.forEach(k => { voicesPerPart[voiceMeta[k].partId] = (voicesPerPart[voiceMeta[k].partId] || 0) + 1; });

    for (const key of keys) {
        const meta = voiceMeta[key];
        const notes = voiceNotes[key].map(n => {
            const start = qToSec(n.qStart);
            const end = qToSec(n.qStart + n.qDur);
            totalDuration = Math.max(totalDuration, end);
            return { midi: n.midi, start, duration: Math.max(0.05, end - start) };
        }).sort((a, b) => a.start - b.start);

        const multi = voicesPerPart[meta.partId] > 1;
        voices.push({
            id: key,
            name: multi ? `${meta.partName} (Voice ${meta.voice})` : meta.partName,
            color: VOICE_COLORS[colorIdx++ % VOICE_COLORS.length],
            notes,
        });
    }

    const tempoQs = Object.keys(tempoMap).map(parseFloat).sort((a, b) => a - b);
    const baseTempo = tempoQs.length ? tempoMap[tempoQs[0]] : 120;

    if (!voices.length) warnings.push('No playable notes found.');
    return { voices, duration: totalDuration, tempo: Math.round(baseTempo), warnings };
}

function tieTypes(noteEl) {
    const res = { start: false, stop: false };
    for (const t of noteEl.getElementsByTagName('tie')) {
        const ty = t.getAttribute('type');
        if (ty === 'start') res.start = true;
        if (ty === 'stop') res.stop = true;
    }
    for (const t of noteEl.getElementsByTagName('tied')) {
        const ty = t.getAttribute('type');
        if (ty === 'start') res.start = true;
        if (ty === 'stop') res.stop = true;
    }
    return res;
}

function round(x) { return Math.round(x * 1000) / 1000; }

function makeQToSec(tempoMap) {
    const evs = Object.keys(tempoMap).map(q => ({ q: parseFloat(q), bpm: tempoMap[q] })).sort((a, b) => a.q - b.q);
    if (!evs.length || evs[0].q > 0) evs.unshift({ q: 0, bpm: evs[0] ? evs[0].bpm : 120 });
    return function qToSec(q) {
        let sec = 0;
        for (let i = 0; i < evs.length; i++) {
            const a = evs[i].q;
            const b = (i + 1 < evs.length) ? evs[i + 1].q : Infinity;
            if (q <= a) break;
            sec += (Math.min(q, b) - a) * (60 / evs[i].bpm);
            if (q <= b) break;
        }
        return sec;
    };
}

// ---------------------------------------------------------------------------
// Playback engine
// ---------------------------------------------------------------------------

class PracticeEngine {
    constructor(score) {
        this.score = score;
        this.ac = null;
        this.player = null;         // shared WebAudioFontPlayer
        this.preset = null;         // decoded WebAudioFont preset = current timbre
        this.timbre = TIMBRES[0].id;
        this.master = null;         // all voices sum here
        this.wet = null;            // reverb send level
        this.reverbOn = true;
        this.voiceGains = {};       // voiceId -> GainNode
        this.state = {};            // voiceId -> { mute, solo }
        this.speed = 1;             // playback speed multiplier (1 = original tempo)
        this.startedAt = 0;         // ac.currentTime when playback started
        this.offset = 0;            // seek position (seconds, original tempo)
        this.playStartOffset = 0;   // offset captured at the moment play() was called
        this.playing = false;
        score.voices.forEach(v => { this.state[v.id] = { mute: false, solo: false }; });
    }

    // Audio graph: voiceGains -> master -> (dry + church reverb) -> output.
    _buildGraph() {
        const ac = this.ac = new (window.AudioContext || window.webkitAudioContext)();
        this.master = ac.createGain();
        const dry = ac.createGain();
        dry.gain.value = 1;
        const conv = ac.createConvolver();
        conv.buffer = makeImpulseResponse(ac, 2.8, 2.4);
        this.wet = ac.createGain();
        this.wet.gain.value = this.reverbOn ? 0.45 : 0;
        this.master.connect(dry).connect(ac.destination);
        this.master.connect(conv).connect(this.wet).connect(ac.destination);
        this.score.voices.forEach(v => {
            const g = ac.createGain();
            g.connect(this.master);
            this.voiceGains[v.id] = g;
        });
    }

    async load(timbreId) {
        if (timbreId) this.timbre = timbreId;
        if (!this.ac) this._buildGraph();
        const player = this.player = await ensureWafPlayer();
        const timbre = TIMBRES.find(t => t.id === this.timbre) || TIMBRES[0];
        this.preset = await loadPreset(player, this.ac, timbre);
        this.applyMix();
    }

    get loaded() { return !!this.preset; }

    setReverb(on) {
        this.reverbOn = on;
        if (this.wet) this.wet.gain.setTargetAtTime(on ? 0.45 : 0, this.ac.currentTime, 0.02);
    }

    applyMix() {
        const anySolo = this.score.voices.some(v => this.state[v.id].solo);
        const now = this.ac ? this.ac.currentTime : 0;
        for (const v of this.score.voices) {
            const st = this.state[v.id];
            const audible = anySolo ? st.solo : !st.mute;
            this.voiceGains[v.id].gain.setTargetAtTime(audible ? 1 : 0, now, 0.015);
        }
    }

    // Mute and solo are mutually exclusive on a voice.
    toggleMute(id) {
        const st = this.state[id];
        st.mute = !st.mute;
        if (st.mute) st.solo = false;
        this.applyMix();
    }

    // Solo is exclusive: only one voice can be soloed at a time.
    toggleSolo(id) {
        const turnOn = !this.state[id].solo;
        for (const v of this.score.voices) this.state[v.id].solo = false;
        this.state[id].solo = turnOn;
        if (turnOn) this.state[id].mute = false;
        this.applyMix();
    }

    async play() {
        if (!this.loaded) await this.load();
        if (this.ac.state === 'suspended') await this.ac.resume();
        this.stop(false);
        const speed = this.speed;
        const offset = this.offset || 0;
        const base = this.ac.currentTime + 0.2;
        this.startedAt = base;
        this.playStartOffset = offset;
        for (const v of this.score.voices) {
            const dest = this.voiceGains[v.id];
            for (const n of v.notes) {
                const end = n.start + n.duration;
                if (end <= offset) continue;                       // already past
                const when = base + Math.max(0, n.start - offset) / speed;
                const dur = (end - Math.max(n.start, offset)) / speed;
                this.player.queueWaveTable(this.ac, dest, this.preset, when, n.midi, dur);
            }
        }
        this.playing = true;
    }

    stop(reset = true) {
        if (this.player && this.ac) { try { this.player.cancelQueue(this.ac); } catch (_) {} }
        this.playing = false;
        this.startedAt = 0;
        if (reset) this.offset = 0;
    }

    // Move the playhead. Returns the clamped position. Caller decides whether to replay.
    seek(sec) {
        this.offset = Math.max(0, Math.min(this.score.duration, sec));
        return this.offset;
    }

    // Elapsed time in original-tempo seconds (for the progress bar).
    elapsed() {
        if (!this.ac || !this.playing) return this.offset || 0;
        return Math.min(this.score.duration, this.playStartOffset + (this.ac.currentTime - this.startedAt) * this.speed);
    }

    dispose() {
        this.stop();
        if (this.ac) { try { this.ac.close(); } catch (_) {} }
    }
}

// ---------------------------------------------------------------------------
// Compressed MusicXML (.mxl) = ZIP with the score inside
// ---------------------------------------------------------------------------

// Reads the ZIP's central directory, takes the score named in META-INF/container.xml (or else
// the first .xml/.musicxml outside META-INF) and inflates it with the browser's own
// DecompressionStream — no extra library.
async function unzipMusicXml(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
        if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('This .mxl file is not a valid compressed MusicXML file.');
    const count = dv.getUint16(eocd + 10, true);
    let pos = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = {};
    for (let n = 0; n < count && dv.getUint32(pos, true) === 0x02014b50; n++) {
        const nameLen = dv.getUint16(pos + 28, true);
        const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
        entries[name] = {
            method: dv.getUint16(pos + 10, true),
            size: dv.getUint32(pos + 20, true),
            offset: dv.getUint32(pos + 42, true),
        };
        pos += 46 + nameLen + dv.getUint16(pos + 30, true) + dv.getUint16(pos + 32, true);
    }
    const read = async (name) => {
        const e = entries[name];
        const lh = e.offset;
        const start = lh + 30 + dv.getUint16(lh + 26, true) + dv.getUint16(lh + 28, true);
        const data = bytes.subarray(start, start + e.size);
        if (e.method === 0) return dec.decode(data);
        if (e.method !== 8) throw new Error('Unsupported compression in this .mxl file.');
        if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open .mxl files — please use a current browser or upload the uncompressed .musicxml.');
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return await new Response(stream).text();
    };
    let root = '';
    if (entries['META-INF/container.xml']) {
        const m = (await read('META-INF/container.xml')).match(/full-path="([^"]+)"/);
        if (m && entries[m[1]]) root = m[1];
    }
    if (!root) root = Object.keys(entries).find(k => !k.startsWith('META-INF/') && /\.(xml|musicxml)$/i.test(k)) || '';
    if (!root) throw new Error('No score found inside this .mxl file.');
    return read(root);
}

// ---------------------------------------------------------------------------
// Modal UI
// ---------------------------------------------------------------------------

export async function openPracticePlayer({ url, xmlString, midiBuffer, title, fileName } = {}) {
    ensureStyles();
    const overlay = document.createElement('div');
    overlay.className = 'practice-overlay';
    overlay.innerHTML = `
        <div class="practice-modal" role="dialog" aria-modal="true">
            <div class="practice-header">
                <div class="practice-title">${escapeHtml(title || fileName || 'Practice Track')}</div>
                <button class="practice-close" title="Close">✕</button>
            </div>
            <div class="practice-body"><div class="practice-loading">Loading practice track…</div></div>
        </div>`;
    document.body.appendChild(overlay);

    const body = overlay.querySelector('.practice-body');
    const close = () => { engine?.dispose(); cancelAnimationFrame(raf); overlay.remove(); };
    overlay.querySelector('.practice-close').addEventListener('click', close);
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    bindEscapeClose(overlay, close);

    let engine = null;
    let raf = 0;

    let score;
    try {
        const name = (fileName || url || '').toLowerCase();
        const isMidi = !!midiBuffer || /\.midi?(\?|$)/.test(name);
        if (isMidi) {
            let buf = midiBuffer;
            if (!buf) {
                const res = await fetch(url);
                if (!res.ok) throw new Error(`Could not load the file (${res.status})`);
                buf = await res.arrayBuffer();
            }
            await ensureMidiLib();
            score = parseMidi(buf);
        } else if (/\.mxl(\?|$)/.test(name)) {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`Could not load the file (${res.status})`);
            score = parseMusicXML(await unzipMusicXml(await res.arrayBuffer()));
        } else {
            let text = xmlString;
            if (!text) {
                const res = await fetch(url);
                if (!res.ok) throw new Error(`Could not load the file (${res.status})`);
                text = await res.text();
            }
            score = parseMusicXML(text);
        }
        if (!score.voices.length) throw new Error(score.warnings[0] || 'No voices found.');
    } catch (err) {
        logger.error('[PracticePlayer] parse failed:', err);
        body.innerHTML = `<div class="practice-error">${escapeHtml(err.message)}</div>`;
        return;
    }

    engine = new PracticeEngine(score);

    body.innerHTML = `
        <div class="practice-voices">
            ${score.voices.map(v => `
                <div class="practice-voice" data-id="${escapeHtml(v.id)}">
                    <span class="practice-swatch" style="background:${v.color}"></span>
                    <span class="practice-voice-name">${escapeHtml(v.name)}</span>
                    <span class="practice-voice-info">${v.notes.length} notes</span>
                    <button class="practice-btn practice-solo" data-id="${escapeHtml(v.id)}">Solo</button>
                    <button class="practice-btn practice-mute" data-id="${escapeHtml(v.id)}">Mute</button>
                </div>`).join('')}
        </div>
        <div class="practice-transport">
            <button class="practice-play">▶ Play</button>
            <button class="practice-stop" disabled>■ Stop</button>
            <button class="practice-skip practice-back" title="Back 5s">⏪</button>
            <button class="practice-skip practice-fwd" title="Forward 5s">⏩</button>
            <div class="practice-progress" title="Click to seek"><div class="practice-progress-fill"></div></div>
            <span class="practice-time">0:00 / ${fmtTime(score.duration)}</span>
        </div>
        <div class="practice-controls">
            <label class="practice-ctrl">Tempo <span class="practice-tempo-val">♩ = ${score.tempo}</span>
                <input type="range" class="practice-tempo" min="50" max="150" step="5" value="100">
            </label>
            <label class="practice-ctrl">Sound
                <select class="practice-timbre">
                    ${TIMBRES.map(t => `<option value="${t.id}">${escapeHtml(t.label)}</option>`).join('')}
                </select>
            </label>
            <label class="practice-ctrl">
                <input type="checkbox" class="practice-reverb" checked> Reverb
            </label>
        </div>
        ${score.warnings.length ? `<div class="practice-warn">${score.warnings.map(escapeHtml).join('<br>')}</div>` : ''}
        <div class="practice-status"></div>`;

    const $ = sel => body.querySelector(sel);
    const playBtn = $('.practice-play');
    const stopBtn = $('.practice-stop');
    const progressEl = $('.practice-progress');
    const fill = $('.practice-progress-fill');
    const timeEl = $('.practice-time');
    const statusEl = $('.practice-status');

    function syncVoiceButtons() {
        body.querySelectorAll('.practice-solo').forEach(b => b.classList.toggle('active', engine.state[b.dataset.id].solo));
        body.querySelectorAll('.practice-mute').forEach(b => b.classList.toggle('active', engine.state[b.dataset.id].mute));
    }
    body.querySelectorAll('.practice-mute').forEach(btn => btn.addEventListener('click', () => {
        engine.toggleMute(btn.dataset.id);
        syncVoiceButtons();
    }));
    body.querySelectorAll('.practice-solo').forEach(btn => btn.addEventListener('click', () => {
        engine.toggleSolo(btn.dataset.id);
        syncVoiceButtons();
    }));

    function updateProgressUi(pos) {
        const pct = score.duration ? (pos / score.duration) * 100 : 0;
        fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
        timeEl.textContent = `${fmtTime(pos)} / ${fmtTime(score.duration)}`;
    }
    function doSeek(sec) {
        const pos = engine.seek(sec);
        if (engine.playing) startPlayback();   // reschedule from the new position
        else updateProgressUi(pos);
    }
    progressEl.addEventListener('click', e => {
        const rect = progressEl.getBoundingClientRect();
        doSeek(((e.clientX - rect.left) / rect.width) * score.duration);
    });
    $('.practice-back').addEventListener('click', () => doSeek(engine.elapsed() - 5));
    $('.practice-fwd').addEventListener('click', () => doSeek(engine.elapsed() + 5));

    $('.practice-tempo').addEventListener('input', e => {
        const pct = parseInt(e.target.value, 10);
        engine.speed = pct / 100;
        const bpm = Math.round(score.tempo * engine.speed);
        $('.practice-tempo-val').textContent = pct === 100 ? `♩ = ${bpm}` : `♩ = ${bpm}  ·  ${pct}%`;
        if (engine.playing) startPlayback();   // reschedule at the new tempo
    });

    $('.practice-reverb').addEventListener('change', e => engine.setReverb(e.target.checked));

    $('.practice-timbre').addEventListener('change', async e => {
        const resumeAt = engine.playing ? engine.elapsed() : null;
        engine.stop(false);
        statusEl.textContent = 'Loading sound…';
        try { await engine.load(e.target.value); statusEl.textContent = ''; }
        catch (err) { statusEl.textContent = 'Could not load sound.'; logger.error('[PracticePlayer]', err); }
        if (resumeAt != null) { engine.seek(resumeAt); startPlayback(); }
    });

    function tick() {
        const el = engine.elapsed();
        const pct = score.duration ? (el / score.duration) * 100 : 0;
        fill.style.width = Math.min(100, pct) + '%';
        timeEl.textContent = `${fmtTime(el)} / ${fmtTime(score.duration)}`;
        if (engine.playing && el >= score.duration) { stopPlayback(); return; }
        if (engine.playing) raf = requestAnimationFrame(tick);
    }

    async function startPlayback() {
        statusEl.textContent = '';
        playBtn.disabled = true;
        try {
            if (!engine.loaded) { statusEl.textContent = 'Loading sound…'; await engine.load(); statusEl.textContent = ''; }
            await engine.play();
        } catch (err) {
            logger.error('[PracticePlayer] play failed:', err);
            statusEl.textContent = 'Playback failed: ' + err.message;
            playBtn.disabled = false;
            return;
        }
        playBtn.disabled = false;
        playBtn.classList.add('hidden');
        stopBtn.disabled = false;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(tick);
    }

    function stopPlayback() {
        engine.stop();
        cancelAnimationFrame(raf);
        playBtn.classList.remove('hidden');
        stopBtn.disabled = true;
        fill.style.width = '0%';
        timeEl.textContent = `0:00 / ${fmtTime(score.duration)}`;
    }

    playBtn.addEventListener('click', startPlayback);
    stopBtn.addEventListener('click', stopPlayback);
}

function fmtTime(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
}
