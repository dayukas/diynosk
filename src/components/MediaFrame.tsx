import { useState } from 'react';
import { Layers } from 'lucide-react';

interface MediaFrameProps {
  src: string;
  alt: string;
  className?: string;
  imgClassName?: string;
  fallbackLabel?: string;
}

export function MediaFrame({
  src,
  alt,
  className = '',
  imgClassName = '',
  fallbackLabel,
}: MediaFrameProps) {
  const [hasError, setHasError] = useState(false);

  if (hasError) {
    return (
      <div
        className={`relative flex flex-col items-center justify-center bg-[#E8E8E4] text-[#4A4D55] p-6 text-center ${className}`}
        role="img"
        aria-label={alt}
      >
        <div
          className="absolute inset-0 opacity-30"
          style={{
            backgroundImage:
              'radial-gradient(circle at 1px 1px, #9CA3AF 1px, transparent 0)',
            backgroundSize: '20px 20px',
          }}
        />
        <Layers className="w-7 h-7 mb-2 text-[#1D4ED8] relative z-10" strokeWidth={1.5} />
        <p className="relative z-10 text-xs font-medium tracking-tight text-[#121316]">
          {fallbackLabel || alt}
        </p>
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden bg-[#EAEAE6] ${className}`}>
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setHasError(true)}
        className={`w-full h-full object-cover ${imgClassName}`}
      />
    </div>
  );
}
