declare module 'mux.js' {
  export interface TransmuxedSegment {
    type: 'video' | 'audio' | 'combined';
    initSegment: Uint8Array;
    data: Uint8Array;
    captions?: unknown[];
    captionStreams?: Record<string, unknown>;
    metadata?: unknown[];
  }

  export class Transmuxer {
    constructor(options?: {
      keepOriginalTimestamps?: boolean;
      remux?: boolean;
      baseMediaDecodeTime?: number;
    });
    on(event: 'data', listener: (segment: TransmuxedSegment) => void): void;
    on(event: 'done', listener: () => void): void;
    off(event: string, listener: (...args: any[]) => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
    resetCaptions(): void;
  }

  const muxjs: {
    mp4: {
      Transmuxer: typeof Transmuxer;
    };
  };

  export default muxjs;
}
