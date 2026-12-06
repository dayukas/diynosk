import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onstart: ((ev: Event) => void) | null;
  onend: ((ev: Event) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

interface UseVoiceSearchOptions {
  lang?: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError?: (message: string) => void;
}

export function useVoiceSearch({ lang, onTranscript, onError }: UseVoiceSearchOptions) {
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  const onErrorRef = useRef(onError);
  onTranscriptRef.current = onTranscript;
  onErrorRef.current = onError;

  const isSupported = typeof window !== 'undefined' && Boolean(getSpeechRecognitionCtor());

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // ignore if already stopped
      }
    }
    setIsListening(false);
  }, []);

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      onErrorRef.current?.('Voice search is not supported in this browser. Try Chrome, Safari, or Edge.');
      return;
    }

    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // ignore cleanup error
      }
      recognitionRef.current = null;
    }

    try {
      const rec = new Ctor();
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      rec.lang = lang || (typeof navigator !== 'undefined' && navigator.language) || 'en-US';

      rec.onstart = () => {
        setIsListening(true);
      };

      rec.onresult = (event: SpeechRecognitionEventLike) => {
        let combined = '';
        let hasFinal = false;
        for (let i = 0; i < event.results.length; i++) {
          const result = event.results[i];
          const piece = result?.[0]?.transcript || '';
          if (piece) {
            combined += (combined ? ' ' : '') + piece.trim();
          }
          if (result?.isFinal) {
            hasFinal = true;
          }
        }
        const clean = combined.replace(/\s+/g, ' ').trim();
        if (clean) {
          onTranscriptRef.current(clean, hasFinal);
        }
      };

      rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
        setIsListening(false);
        recognitionRef.current = null;
        const code = String(event?.error || '').toLowerCase();
        if (code === 'aborted') return;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          onErrorRef.current?.('Microphone permission denied. Allow mic access to use voice search.');
        } else if (code === 'no-speech') {
          onErrorRef.current?.('No speech detected. Tap the microphone and speak your search.');
        } else if (code === 'audio-capture') {
          onErrorRef.current?.('No microphone found on this device.');
        } else if (code === 'network') {
          onErrorRef.current?.('Voice recognition could not connect. Check your connection and try again.');
        } else {
          onErrorRef.current?.('Voice search could not start. Please try again.');
        }
      };

      rec.onend = () => {
        setIsListening(false);
        if (recognitionRef.current === rec) {
          recognitionRef.current = null;
        }
      };

      recognitionRef.current = rec;
      rec.start();
    } catch {
      setIsListening(false);
      recognitionRef.current = null;
      onErrorRef.current?.('Could not start voice search. Check microphone permissions.');
    }
  }, [lang]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // ignore unmount abort errors
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  return {
    isSupported,
    isListening,
    startListening,
    stopListening,
    toggleListening,
  };
}
