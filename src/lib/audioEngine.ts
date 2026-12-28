/**
 * Offline Audio Engine
 * --------------------
 * Plays real local audio files (`HTMLAudioElement` via Object URLs) and
 * synthesizes gentle, warm offline chord progressions via Web Audio API for
 * bundled sample tracks — zero external audio URLs or internet requests.
 */

import type { Track } from '../types/music';

interface SynthHandle {
  ctx: AudioContext;
  masterGain: GainNode;
  timer: number;
  chordStep: number;
  stopped: boolean;
}

export class OfflineAudioEngine {
  private audioEl: HTMLAudioElement;
  private synth: SynthHandle | null = null;
  private currentTrack: Track | null = null;
  private isPlayingState = false;
  private volume = 0.72;
  private muted = false;
  private virtualTime = 0;
  private lastTickMs = 0;
  private rafClock: number | null = null;
  private onTimeUpdate: (time: number) => void;
  private onEnded: () => void;

  constructor(callbacks: { onTimeUpdate: (time: number) => void; onEnded: () => void }) {
    this.onTimeUpdate = callbacks.onTimeUpdate;
    this.onEnded = callbacks.onEnded;

    this.audioEl = new Audio();
    this.audioEl.preload = 'metadata';
    this.audioEl.volume = this.volume;

    this.audioEl.addEventListener('timeupdate', () => {
      if (this.currentTrack?.audioUrl) {
        this.virtualTime = this.audioEl.currentTime;
        this.onTimeUpdate(this.virtualTime);
      }
    });

    this.audioEl.addEventListener('ended', () => {
      if (this.currentTrack?.audioUrl) {
        this.onEnded();
      }
    });
  }

  setVolume(volume: number, muted: boolean): void {
    this.volume = Math.min(1, Math.max(0, volume));
    this.muted = muted;
    const effective = muted ? 0 : this.volume;
    this.audioEl.volume = effective;
    if (this.synth) {
      try {
        this.synth.masterGain.gain.setTargetAtTime(effective * 0.14, this.synth.ctx.currentTime, 0.05);
      } catch {
        // ignore closed context
      }
    }
  }

  load(track: Track, autoPlay: boolean): void {
    this.stopSynth();
    this.stopClock();
    this.currentTrack = track;
    this.virtualTime = 0;

    if (track.audioUrl) {
      if (this.audioEl.src !== track.audioUrl) {
        this.audioEl.src = track.audioUrl;
      }
      this.audioEl.currentTime = 0;
      this.audioEl.volume = this.muted ? 0 : this.volume;
      if (autoPlay) {
        this.play();
      } else {
        this.isPlayingState = false;
      }
    } else {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      if (autoPlay) {
        this.play();
      } else {
        this.isPlayingState = false;
      }
    }
  }

  play(): void {
    if (!this.currentTrack) return;
    this.isPlayingState = true;

    if (this.currentTrack.audioUrl) {
      this.stopSynth();
      this.stopClock();
      void this.audioEl.play().catch(() => {
        // Autoplay restriction fallback: keep track paused gracefully
      });
      this.startSmoothLocalTick();
    } else {
      this.startSynth(this.currentTrack);
      this.startVirtualClock();
    }
  }

  pause(): void {
    this.isPlayingState = false;
    this.audioEl.pause();
    this.stopSynth();
    this.stopClock();
  }

  seek(seconds: number): void {
    if (!this.currentTrack) return;
    const clamped = Math.max(0, Math.min(seconds, this.currentTrack.duration || 0));
    this.virtualTime = clamped;
    if (this.currentTrack.audioUrl) {
      try {
        this.audioEl.currentTime = clamped;
      } catch {
        // ignore if metadata not yet loaded
      }
    }
    this.onTimeUpdate(clamped);
  }

  getCurrentTime(): number {
    if (this.currentTrack?.audioUrl) {
      return this.audioEl.currentTime || this.virtualTime;
    }
    return this.virtualTime;
  }

  destroy(): void {
    this.pause();
    this.audioEl.src = '';
  }

  private startSmoothLocalTick(): void {
    this.stopClock();
    let lastEmit = 0;
    const tick = (now: number) => {
      if (!this.isPlayingState || !this.currentTrack?.audioUrl) return;
      if (now - lastEmit >= 50) {
        lastEmit = now;
        this.virtualTime = this.audioEl.currentTime;
        this.onTimeUpdate(this.virtualTime);
      }
      this.rafClock = window.requestAnimationFrame(tick);
    };
    this.rafClock = window.requestAnimationFrame(tick);
  }

  private startVirtualClock(): void {
    this.stopClock();
    this.lastTickMs = performance.now();
    let lastEmit = this.lastTickMs;
    const tick = (now: number) => {
      if (!this.isPlayingState || !this.currentTrack || this.currentTrack.audioUrl) return;
      const dt = Math.min(0.25, Math.max(0, (now - this.lastTickMs) / 1000));
      this.lastTickMs = now;
      this.virtualTime += dt;
      if (this.virtualTime >= this.currentTrack.duration) {
        this.virtualTime = this.currentTrack.duration;
        this.onTimeUpdate(this.virtualTime);
        this.onEnded();
        return;
      }
      if (now - lastEmit >= 50) {
        lastEmit = now;
        this.onTimeUpdate(this.virtualTime);
      }
      this.rafClock = window.requestAnimationFrame(tick);
    };
    this.rafClock = window.requestAnimationFrame(tick);
  }

  private stopClock(): void {
    if (this.rafClock !== null) {
      window.cancelAnimationFrame(this.rafClock);
      this.rafClock = null;
    }
  }

  private startSynth(track: Track): void {
    this.stopSynth();
    const profile = track.synthProfile;
    if (!profile || typeof window === 'undefined') return;

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      const masterGain = ctx.createGain();
      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = profile.mood === 'bright' ? 1450 : profile.mood === 'night' ? 920 : 1120;

      const effective = this.muted ? 0 : this.volume;
      masterGain.gain.value = effective * 0.14;

      lowpass.connect(masterGain);
      masterGain.connect(ctx.destination);

      const chordMs = Math.max(1800, Math.round((60 / profile.bpm) * 4 * 1000));
      const handle: SynthHandle = {
        ctx,
        masterGain,
        timer: 0,
        chordStep: Math.floor((this.virtualTime * 1000) / chordMs) % profile.chords.length,
        stopped: false,
      };

      const triggerChord = () => {
        if (handle.stopped || ctx.state === 'closed') return;
        const chord = profile.chords[handle.chordStep % profile.chords.length];
        handle.chordStep += 1;
        const now = ctx.currentTime;
        const dur = chordMs / 1000;

        for (let i = 0; i < chord.length; i++) {
          const osc = ctx.createOscillator();
          const noteGain = ctx.createGain();
          osc.type = i === 0 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(i === 0 ? chord[i] * 0.5 : chord[i], now);
          osc.detune.value = (i - 1.5) * 4;

          noteGain.gain.setValueAtTime(0.0001, now);
          noteGain.gain.exponentialRampToValueAtTime(i === 0 ? 0.36 : 0.18, now + 0.32);
          noteGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.96);

          osc.connect(noteGain);
          noteGain.connect(lowpass);
          osc.start(now);
          osc.stop(now + dur);
        }
      };

      void ctx.resume().catch(() => {});
      triggerChord();
      handle.timer = window.setInterval(triggerChord, chordMs);
      this.synth = handle;
    } catch {
      // Silently run monotonic clock if audio device is unavailable (e.g. headless browser)
    }
  }

  private stopSynth(): void {
    if (!this.synth) return;
    this.synth.stopped = true;
    window.clearInterval(this.synth.timer);
    try {
      void this.synth.ctx.close();
    } catch {
      // ignore
    }
    this.synth = null;
  }
}
