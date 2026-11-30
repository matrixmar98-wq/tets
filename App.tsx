import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Moon, Sun, Headphones, ArrowUpRight } from 'lucide-react';
import {
  ARCHIVAL_ARTIFACTS,
  NarratorVoiceId,
  STORY_CHAPTERS,
  StoryChapter,
  VOCABULARY_GLOSSARY,
} from './data/storyData';
import { DioramaStage } from './components/DioramaStage';
import { SynchronizedReader, TranslationMode } from './components/SynchronizedReader';
import { AudioPlayerBar } from './components/AudioPlayerBar';
import { LightboxModal } from './components/LightboxModal';
import { ambientSoundscape } from './utils/ambientAudio';

export default function App() {
  const [activeChapterIdx, setActiveChapterIdx] = useState(0);
  const [activeStanzaIdx, setActiveStanzaIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [selectedVoice, setSelectedVoice] = useState<NarratorVoiceId>('Charon');
  const [translationMode, setTranslationMode] = useState<TranslationMode>('ar');
  const [ambientEnabled, setAmbientEnabled] = useState(false);
  const [darkStudy, setDarkStudy] = useState(false);
  const [lightboxChapter, setLightboxChapter] = useState<StoryChapter | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlCacheRef = useRef<Map<string, string>>(new Map());
  const inFlightFetchesRef = useRef<Map<string, Promise<string>>>(new Map());
  const playRequestIdRef = useRef(0);
  const pendingSeekRatioRef = useRef<number | null>(null);

  const activeChapter = STORY_CHAPTERS[activeChapterIdx];

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkStudy) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [darkStudy]);

  // Cleanup object URLs and ambient soundscape on unmount
  useEffect(() => {
    const cache = audioUrlCacheRef.current;
    return () => {
      ambientSoundscape.stop();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
      cache.forEach((url) => URL.revokeObjectURL(url));
      cache.clear();
    };
  }, []);

  const fetchStanzaAudioUrl = useCallback(
    async (chapterId: string, stanzaIndex: number, voice: NarratorVoiceId): Promise<string> => {
      const cacheKey = `${chapterId}:${stanzaIndex}:${voice}`;
      const existing = audioUrlCacheRef.current.get(cacheKey);
      if (existing) return existing;

      const inflight = inFlightFetchesRef.current.get(cacheKey);
      if (inflight) return inflight;

      const chapter = STORY_CHAPTERS.find((c) => c.id === chapterId);
      const stanza = chapter?.stanzas[stanzaIndex];
      if (!stanza) {
        throw new Error('Der ausgewählte Textabschnitt wurde nicht gefunden.');
      }

      const fetchPromise = (async () => {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: stanza.german,
            voice,
          }),
        });

        if (!res.ok) {
          let errMsg = 'Fehler beim Laden der deutschen Sprachaufnahme.';
          try {
            const payload = (await res.json()) as { error?: string };
            if (payload?.error) errMsg = payload.error;
          } catch {
            // fallback message
          }
          throw new Error(errMsg);
        }

        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        audioUrlCacheRef.current.set(cacheKey, objectUrl);
        return objectUrl;
      })();

      inFlightFetchesRef.current.set(cacheKey, fetchPromise);
      try {
        return await fetchPromise;
      } finally {
        inFlightFetchesRef.current.delete(cacheKey);
      }
    },
    []
  );

  const prefetchNextStanza = useCallback(
    (chapterIdx: number, stanzaIdx: number, voice: NarratorVoiceId) => {
      const chapter = STORY_CHAPTERS[chapterIdx];
      if (!chapter) return;
      if (stanzaIdx + 1 < chapter.stanzas.length) {
        void fetchStanzaAudioUrl(chapter.id, stanzaIdx + 1, voice).catch(() => {});
      } else if (chapterIdx + 1 < STORY_CHAPTERS.length) {
        const nextChapter = STORY_CHAPTERS[chapterIdx + 1];
        void fetchStanzaAudioUrl(nextChapter.id, 0, voice).catch(() => {});
      }
    },
    [fetchStanzaAudioUrl]
  );

  const playStanza = useCallback(
    async (
      chapterIdx: number,
      stanzaIdx: number,
      voice: NarratorVoiceId,
      seekRatio?: number
    ) => {
      const requestId = ++playRequestIdRef.current;
      const chapter = STORY_CHAPTERS[chapterIdx];
      if (!chapter || !chapter.stanzas[stanzaIdx]) return;

      setActiveChapterIdx(chapterIdx);
      setActiveStanzaIdx(stanzaIdx);
      setAudioError(null);
      setIsLoadingAudio(true);
      pendingSeekRatioRef.current = typeof seekRatio === 'number' ? seekRatio : null;

      if (audioRef.current) {
        audioRef.current.pause();
      }

      try {
        const audioUrl = await fetchStanzaAudioUrl(chapter.id, stanzaIdx, voice);
        if (requestId !== playRequestIdRef.current) return;

        if (!audioRef.current) {
          audioRef.current = new Audio();
        }

        const audio = audioRef.current;
        audio.src = audioUrl;
        audio.playbackRate = playbackRate;

        const applyPendingSeek = () => {
          if (
            pendingSeekRatioRef.current !== null &&
            Number.isFinite(audio.duration) &&
            audio.duration > 0
          ) {
            audio.currentTime = audio.duration * pendingSeekRatioRef.current;
            pendingSeekRatioRef.current = null;
          }
          setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
          setCurrentTime(audio.currentTime || 0);
        };

        audio.onloadedmetadata = applyPendingSeek;

        await audio.play();
        if (requestId !== playRequestIdRef.current) {
          audio.pause();
          return;
        }

        applyPendingSeek();
        setIsLoadingAudio(false);
        setIsPlaying(true);

        // Background prefetch for seamless continuous reading
        prefetchNextStanza(chapterIdx, stanzaIdx, voice);
      } catch (err) {
        if (requestId !== playRequestIdRef.current) return;
        setIsLoadingAudio(false);
        setIsPlaying(false);
        setAudioError(
          err instanceof Error
            ? err.message
            : 'Die Audioaufnahme konnte nicht abgespielt werden.'
        );
      }
    },
    [fetchStanzaAudioUrl, playbackRate, prefetchNextStanza]
  );

  // Animation frame loop for smooth 60fps word synchronization + ended auto-advance
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    let rafId = 0;
    const tick = () => {
      if (audioRef.current && !audioRef.current.paused) {
        setCurrentTime(audioRef.current.currentTime);
        if (Number.isFinite(audioRef.current.duration)) {
          setDuration(audioRef.current.duration);
        }
        rafId = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }

    const handleEnded = () => {
      const currentChapter = STORY_CHAPTERS[activeChapterIdx];
      if (activeStanzaIdx + 1 < currentChapter.stanzas.length) {
        void playStanza(activeChapterIdx, activeStanzaIdx + 1, selectedVoice);
      } else if (activeChapterIdx + 1 < STORY_CHAPTERS.length) {
        void playStanza(activeChapterIdx + 1, 0, selectedVoice);
      } else {
        setIsPlaying(false);
        setCurrentTime(0);
      }
    };

    audio.onended = handleEnded;

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, activeChapterIdx, activeStanzaIdx, selectedVoice, playStanza]);

  // Keep playbackRate synced live
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  const handleTogglePlay = () => {
    if (isLoadingAudio) return;
    const audio = audioRef.current;

    if (isPlaying && audio) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    // Resume paused audio if it belongs to current stanza & voice
    if (audio && audio.src && audio.paused && audio.currentTime > 0 && !audio.ended) {
      void audio.play().then(() => setIsPlaying(true));
      return;
    }

    void playStanza(activeChapterIdx, activeStanzaIdx, selectedVoice);
  };

  const handleSelectStanza = (stanzaIndex: number, seekRatio?: number) => {
    // If clicking within currently loaded & playing/paused stanza with a seek ratio
    if (
      stanzaIndex === activeStanzaIdx &&
      typeof seekRatio === 'number' &&
      audioRef.current &&
      audioRef.current.src &&
      Number.isFinite(audioRef.current.duration) &&
      audioRef.current.duration > 0
    ) {
      audioRef.current.currentTime = audioRef.current.duration * seekRatio;
      setCurrentTime(audioRef.current.currentTime);
      if (audioRef.current.paused) {
        void audioRef.current.play().then(() => setIsPlaying(true));
      }
      return;
    }

    void playStanza(activeChapterIdx, stanzaIndex, selectedVoice, seekRatio);
  };

  const handleSeek = (ratio: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    audio.currentTime = audio.duration * ratio;
    setCurrentTime(audio.currentTime);
  };

  const handleSelectChapter = (chapterIndex: number, autoplay = true) => {
    playRequestIdRef.current++;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    setActiveChapterIdx(chapterIndex);
    setActiveStanzaIdx(0);
    setCurrentTime(0);
    setDuration(0);
    setAudioError(null);
    setIsPlaying(false);

    if (autoplay) {
      void playStanza(chapterIndex, 0, selectedVoice);
    }
  };

  const handleVoiceChange = (newVoice: NarratorVoiceId) => {
    setSelectedVoice(newVoice);
    if (isPlaying) {
      void playStanza(activeChapterIdx, activeStanzaIdx, newVoice);
    } else if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      setCurrentTime(0);
      setDuration(0);
    }
  };

  const handleToggleAmbient = () => {
    if (ambientEnabled) {
      ambientSoundscape.stop();
      setAmbientEnabled(false);
    } else {
      ambientSoundscape.start();
      setAmbientEnabled(true);
    }
  };

  const stanzaProgress =
    duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;

  return (
    <div className="archival-paper-bg min-h-screen text-[#1E1B18] transition-colors duration-300 dark:text-[#F4EFE6]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="border-b border-[#D6CEC0] bg-[#F4EFE6]/90 backdrop-blur-sm dark:border-[#2E2720] dark:bg-[#161310]/90">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-8 px-6 py-4">
          {/* Zone 1: Single-element wordmark */}
          <a
            href="#hoerbuch"
            className="font-display text-2xl font-semibold tracking-tight text-[#1E1B18] whitespace-nowrap shrink-0 dark:text-[#F4EFE6]"
          >
            Erinnerungsarchiv
          </a>

          {/* Zone 2: 4 concise single-line nav links */}
          <nav
            aria-label="Hauptnavigation"
            className="hidden md:flex items-center gap-7 text-sm text-[#5C5349] dark:text-[#B5AA9B]"
          >
            <a
              href="#hoerbuch"
              className="hover:text-[#1E1B18] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 dark:hover:text-[#F4EFE6]"
            >
              Hörbuch
            </a>
            <a
              href="#kapitel"
              className="hover:text-[#1E1B18] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 dark:hover:text-[#F4EFE6]"
            >
              Kapitel
            </a>
            <a
              href="#erinnerungsstuecke"
              className="hover:text-[#1E1B18] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 dark:hover:text-[#F4EFE6]"
            >
              Fundstücke
            </a>
            <a
              href="#wortschatz"
              className="hover:text-[#1E1B18] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 dark:hover:text-[#F4EFE6]"
            >
              Wortschatz
            </a>
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleTogglePlay}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-sm bg-[#8C3B1E] px-4 py-2 text-xs font-medium text-[#FBF9F5] transition-colors hover:bg-[#732F17] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8C3B1E] whitespace-nowrap shrink-0 dark:bg-[#D97757] dark:text-[#161310] dark:hover:bg-[#C66546]"
            >
              <Headphones className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{isPlaying ? 'Pause' : 'Jetzt anhören'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1240px] px-6 py-8 sm:py-12">
        {/* Archival Folio Masthead Strip (Workspace toolbar below header) */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-[#D6CEC0] pb-5 dark:border-[#2E2720]">
          <div className="flex flex-wrap items-center gap-2 text-xs tracking-wide text-[#6B6257] dark:text-[#A89E91]">
            <span className="font-medium text-[#1E1B18] dark:text-[#F4EFE6]">
              Die Uhr unter dem Schnee
            </span>
            <span aria-hidden="true">·</span>
            <span>Erinnerungen von Heinrich Weber (1945–1998)</span>
            <span aria-hidden="true">·</span>
            <span>Illustriertes 3D-Hörbuch auf Deutsch</span>
          </div>

          <button
            type="button"
            onClick={() => setDarkStudy((prev) => !prev)}
            className="inline-flex min-h-[36px] items-center gap-2 rounded-sm border border-[#D6CEC0] bg-[#FBF9F5] px-3 py-1.5 text-xs font-medium text-[#4A423A] transition-colors hover:bg-[#EAE3D5] whitespace-nowrap shrink-0 dark:border-[#383028] dark:bg-[#211C17] dark:text-[#D6CEBE] dark:hover:bg-[#2C251F]"
          >
            {darkStudy ? (
              <>
                <Sun className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Archivpapier</span>
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>Kerzenlicht</span>
              </>
            )}
          </button>
        </div>

        {/* Section 1: Primary 3D Audiobook Theater */}
        <section id="hoerbuch" aria-label="Aktives Kapitel" className="scroll-mt-8">
          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-12">
            {/* Left 5 Columns: 3D Diorama Plate + Audio Console */}
            <div className="lg:col-span-5 lg:sticky lg:top-8">
              <DioramaStage
                chapter={activeChapter}
                isPlaying={isPlaying}
                onExpand={() => setLightboxChapter(activeChapter)}
              />

              <AudioPlayerBar
                isPlaying={isPlaying}
                isLoading={isLoadingAudio}
                errorMessage={audioError}
                currentTime={currentTime}
                duration={duration}
                activeStanzaIndex={activeStanzaIdx}
                totalStanzas={activeChapter.stanzas.length}
                playbackRate={playbackRate}
                selectedVoice={selectedVoice}
                ambientEnabled={ambientEnabled}
                hasPrevChapter={activeChapterIdx > 0}
                hasNextChapter={activeChapterIdx < STORY_CHAPTERS.length - 1}
                onTogglePlay={handleTogglePlay}
                onPrevChapter={() =>
                  activeChapterIdx > 0 && handleSelectChapter(activeChapterIdx - 1, true)
                }
                onNextChapter={() =>
                  activeChapterIdx < STORY_CHAPTERS.length - 1 &&
                  handleSelectChapter(activeChapterIdx + 1, true)
                }
                onSelectStanza={(idx) => handleSelectStanza(idx)}
                onSeek={handleSeek}
                onPlaybackRateChange={setPlaybackRate}
                onVoiceChange={handleVoiceChange}
                onToggleAmbient={handleToggleAmbient}
                onRetry={() =>
                  void playStanza(activeChapterIdx, activeStanzaIdx, selectedVoice)
                }
              />
            </div>

            {/* Right 7 Columns: Synchronized German Reading Folio */}
            <div className="lg:col-span-7">
              <SynchronizedReader
                chapter={activeChapter}
                activeStanzaIndex={activeStanzaIdx}
                stanzaProgress={stanzaProgress}
                isPlaying={isPlaying}
                translationMode={translationMode}
                onTranslationModeChange={setTranslationMode}
                onSelectStanza={handleSelectStanza}
              />
            </div>
          </div>
        </section>

        {/* Section 2: 6-Chapter 3D Diorama Archive */}
        <section
          id="kapitel"
          aria-labelledby="heading-kapitel"
          className="mt-20 border-t border-[#D6CEC0] pt-14 scroll-mt-8 dark:border-[#2E2720]"
        >
          <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-xs tracking-wide text-[#8C3B1E] dark:text-[#D97757]">
                Sechs Kapitel · Chronologische Reihenfolge
              </p>
              <h2
                id="heading-kapitel"
                className="mt-1 font-display text-3xl font-semibold text-[#1E1B18] dark:text-[#F4EFE6]"
              >
                Kapitelverzeichnis und 3D-Tafeln
              </h2>
            </div>
            <p className="max-w-md text-sm text-[#5C5349] dark:text-[#A89E91]">
              Jedes Kapitel verbindet ein handgefertigtes 3D-Erinnerungsdiorama mit der gesprochenen deutschen Erzählung.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {STORY_CHAPTERS.map((chapter, idx) => {
              const isSelected = idx === activeChapterIdx;
              return (
                <button
                  key={chapter.id}
                  type="button"
                  onClick={() => {
                    handleSelectChapter(idx, true);
                    document.getElementById('hoerbuch')?.scrollIntoView({ behavior: 'smooth' });
                  }}
                  className={`group flex flex-col overflow-hidden rounded-sm border text-left transition-colors ${
                    isSelected
                      ? 'border-[#8C3B1E] bg-[#EAE3D5]/70 dark:border-[#D97757] dark:bg-[#231D18]'
                      : 'border-[#D6CEC0] bg-[#FBF9F5]/75 hover:border-[#A89E91] hover:bg-[#EAE3D5]/45 dark:border-[#2E2720] dark:bg-[#1B1713] dark:hover:border-[#4A3F34]'
                  }`}
                >
                  <div className="aspect-[4/3] w-full overflow-hidden bg-[#211C17]">
                    <img
                      src={chapter.imageUrl}
                      alt={chapter.imageAlt}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                    />
                  </div>

                  <div className="flex flex-1 flex-col justify-between p-5">
                    <div>
                      <div className="flex items-center justify-between gap-2 text-xs text-[#6B6257] dark:text-[#A89E91]">
                        <span>
                          Kapitel {chapter.roman} · {chapter.dateLabel}
                        </span>
                        <span className="font-mono-tabular">{chapter.estimatedMinutes}</span>
                      </div>

                      <h3 className="mt-2 font-display text-xl font-semibold text-[#1E1B18] dark:text-[#F4EFE6]">
                        {chapter.title}
                      </h3>
                      <p className="mt-1.5 text-sm leading-relaxed text-[#5C5349] dark:text-[#B2A697]">
                        {chapter.subtitle}
                      </p>
                    </div>

                    <div className="mt-4 flex items-center justify-between border-t border-[#D6CEC0]/70 pt-3 text-xs font-medium dark:border-[#2E2720]">
                      <span
                        className={
                          isSelected
                            ? 'text-[#8C3B1E] dark:text-[#D97757]'
                            : 'text-[#4A423A] group-hover:text-[#8C3B1E] dark:text-[#C8BEB0] dark:group-hover:text-[#D97757]'
                        }
                      >
                        {isSelected ? 'Ausgewähltes Kapitel' : 'Kapitel anhören'}
                      </span>
                      <ArrowUpRight className="h-3.5 w-3.5 opacity-70" strokeWidth={1.75} />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Section 3: Archival Keepsakes */}
        <section
          id="erinnerungsstuecke"
          aria-labelledby="heading-fundstuecke"
          className="mt-20 border-t border-[#D6CEC0] pt-14 scroll-mt-8 dark:border-[#2E2720]"
        >
          <div className="mb-8">
            <p className="text-xs tracking-wide text-[#8C3B1E] dark:text-[#D97757]">
              Materielle Zeugen · Nachlass Heinrich Weber
            </p>
            <h2
              id="heading-fundstuecke"
              className="mt-1 font-display text-3xl font-semibold text-[#1E1B18] dark:text-[#F4EFE6]"
            >
              Erhaltene Erinnerungsstücke
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
            {ARCHIVAL_ARTIFACTS.map((item) => {
              const linkedIdx = STORY_CHAPTERS.findIndex((c) => c.id === item.linkedChapterId);
              return (
                <article
                  key={item.id}
                  className="flex flex-col justify-between rounded-sm border border-[#D6CEC0] bg-[#FBF9F5]/80 p-6 dark:border-[#2E2720] dark:bg-[#1B1713]"
                >
                  <div>
                    <div className="font-mono-tabular text-xs text-[#6B6257] dark:text-[#A89E91]">
                      {item.accessionNo} · {item.year}
                    </div>
                    <h3 className="mt-2 font-display text-2xl font-semibold text-[#1E1B18] dark:text-[#F4EFE6]">
                      {item.title}
                    </h3>
                    <p className="mt-1 text-xs italic text-[#786E62] dark:text-[#A89E91]">
                      {item.germanSub}
                    </p>
                    <p className="mt-4 text-sm leading-relaxed text-[#4A423A] dark:text-[#C8BEB0]">
                      {item.description}
                    </p>
                    <p
                      dir="rtl"
                      className="mt-3 border-t border-[#D6CEC0]/70 pt-3 text-xs leading-relaxed text-[#6B6257] dark:border-[#2E2720] dark:text-[#9E9385]"
                    >
                      {item.arabicNote}
                    </p>
                  </div>

                  <div className="mt-5 flex items-center justify-between border-t border-[#D6CEC0] pt-4 dark:border-[#2E2720]">
                    <span className="text-xs text-[#6B6257] dark:text-[#9E9385]">
                      {item.material}
                    </span>
                    {linkedIdx >= 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          handleSelectChapter(linkedIdx, true);
                          document
                            .getElementById('hoerbuch')
                            ?.scrollIntoView({ behavior: 'smooth' });
                        }}
                        className="text-xs font-medium text-[#8C3B1E] hover:underline underline-offset-4 whitespace-nowrap shrink-0 dark:text-[#D97757]"
                      >
                        Im Kapitel hören
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {/* Section 4: Curatorial Afterword & German Vocabulary Table */}
        <section
          id="wortschatz"
          aria-labelledby="heading-wortschatz"
          className="mt-20 border-t border-[#D6CEC0] pt-14 scroll-mt-8 dark:border-[#2E2720]"
        >
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <p className="text-xs tracking-wide text-[#8C3B1E] dark:text-[#D97757]">
                Nachwort & Sprachbegleitung
              </p>
              <h2
                id="heading-wortschatz"
                className="mt-1 font-display text-3xl font-semibold text-[#1E1B18] dark:text-[#F4EFE6]"
              >
                Über das Erinnern
              </h2>
              <div className="mt-4 max-w-prose space-y-4 text-sm leading-relaxed text-[#4A423A] dark:text-[#C8BEB0]">
                <p>
                  Kriegsgeschichten werden oft in großen Zahlen erzählt — dabei lebt die wahre
                  Erinnerung in den leisen Dingen: in einer angehaltenen Taschenuhr, in einem
                  geteilten Stück Brot oder in einer Hand, die im Nebel nicht loslässt.
                </p>
                <p>
                  Dieses Hörbuch verbindet langsame, deutlich gesprochene deutsche Prosa mit
                  dreidimensionalen Miniaturszenen und einer optionalen arabischen oder englischen
                  Mitlesehilfe, damit jedes Wort gehört, gesehen und verstanden werden kann.
                </p>
              </div>
            </div>

            <div className="lg:col-span-7">
              <h3 className="font-display text-2xl font-semibold text-[#1E1B18] dark:text-[#F4EFE6]">
                Wortschatz der Erinnerung
              </h3>
              <div className="mt-4 overflow-x-auto border-t border-[#D6CEC0] dark:border-[#2E2720]">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#D6CEC0] text-xs text-[#6B6257] dark:border-[#2E2720] dark:text-[#A89E91]">
                      <th className="py-3 pr-4 font-medium">Deutsch</th>
                      <th className="py-3 pr-4 font-medium">Aussprache</th>
                      <th className="py-3 pr-4 font-medium">English</th>
                      <th className="py-3 text-right font-medium">العربية</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#D6CEC0]/70 dark:divide-[#2E2720]">
                    {VOCABULARY_GLOSSARY.map((entry) => (
                      <tr key={entry.word}>
                        <td className="py-3.5 pr-4 font-medium text-[#1E1B18] dark:text-[#F4EFE6]">
                          <span className="mr-1 text-xs font-normal text-[#786E62] dark:text-[#9E9385]">
                            {entry.article}
                          </span>
                          {entry.word}
                        </td>
                        <td className="font-mono-tabular py-3.5 pr-4 text-xs text-[#6B6257] dark:text-[#A89E91]">
                          {entry.pronunciation}
                        </td>
                        <td className="py-3.5 pr-4 text-[#4A423A] dark:text-[#C8BEB0]">
                          {entry.english}
                        </td>
                        <td
                          dir="rtl"
                          className="py-3.5 text-right text-[#4A423A] dark:text-[#C8BEB0]"
                        >
                          {entry.arabic}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Archival Footer */}
      <footer className="mt-20 border-t border-[#D6CEC0] py-8 dark:border-[#2E2720]">
        <div className="mx-auto flex max-w-[1240px] flex-col items-start justify-between gap-4 px-6 text-xs text-[#6B6257] sm:flex-row sm:items-center dark:text-[#9E9385]">
          <p>
            Erinnerungsarchiv · Die Uhr unter dem Schnee · Illustriertes deutsches Hörbuch
          </p>
          <div className="flex items-center gap-4">
            <a href="#hoerbuch" className="hover:text-[#1E1B18] dark:hover:text-[#F4EFE6]">
              Zum Hörbuch
            </a>
            <span aria-hidden="true">·</span>
            <a href="#kapitel" className="hover:text-[#1E1B18] dark:hover:text-[#F4EFE6]">
              Alle Kapitel
            </a>
          </div>
        </div>
      </footer>

      <LightboxModal
        chapter={lightboxChapter}
        onClose={() => setLightboxChapter(null)}
      />
    </div>
  );
}
