import React, { useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { DietaryTag } from '../../types/brewos';

interface DietaryMarkProps {
  dietary: DietaryTag;
  showLabel?: boolean;
  dark?: boolean;
}

export function DietaryMark({ dietary, showLabel = false, dark = false }: DietaryMarkProps) {
  const config = {
    VEG: {
      border: 'border-[#15803D]',
      fill: 'bg-[#15803D]',
      text: dark ? 'text-emerald-400' : 'text-[#15803D]',
      label: 'Veg',
      triangle: false,
    },
    NON_VEG: {
      border: 'border-[#B91C1C]',
      fill: 'bg-[#B91C1C]',
      text: dark ? 'text-rose-400' : 'text-[#B91C1C]',
      label: 'Non-Veg',
      triangle: true,
    },
    EGG: {
      border: 'border-[#B45309]',
      fill: 'bg-[#B45309]',
      text: dark ? 'text-amber-400' : 'text-[#B45309]',
      label: 'Egg',
      triangle: false,
    },
  }[dietary];

  return (
    <span className="inline-flex items-center gap-1.5 shrink-0">
      <span
        aria-label={config.label}
        title={config.label}
        className={`inline-flex items-center justify-center w-4 h-4 rounded-[3px] border-[1.5px] ${config.border} bg-white/95 shrink-0`}
      >
        {config.triangle ? (
          <span
            className="w-0 h-0 border-l-[4px] border-l-transparent border-r-[4px] border-r-transparent border-b-[7px] border-b-[#B91C1C]"
          />
        ) : (
          <span className={`w-2 h-2 rounded-full ${config.fill}`} />
        )}
      </span>
      {showLabel && (
        <span className={`text-xs font-medium ${config.text}`}>{config.label}</span>
      )}
    </span>
  );
}

interface DishThumbnailProps {
  src: string;
  alt: string;
  className?: string;
  outOfStock?: boolean;
}

export function DishThumbnail({
  src,
  alt,
  className = 'w-24 h-20',
  outOfStock = false,
}: DishThumbnailProps) {
  const [failed, setFailed] = useState(false);

  if (failed || !src) {
    return (
      <div
        className={`${className} rounded-xl bg-gradient-to-br from-[#EAE4D9] to-[#DDD5C7] border border-[#E2DACD] flex flex-col items-center justify-center text-[#6E6359] shrink-0 overflow-hidden ${
          outOfStock ? 'grayscale opacity-60' : ''
        }`}
      >
        <UtensilsCrossed className="w-5 h-5 opacity-70" />
      </div>
    );
  }

  return (
    <div
      className={`${className} rounded-xl overflow-hidden bg-[#EAE4D9] shrink-0 relative ${
        outOfStock ? 'grayscale opacity-60' : ''
      }`}
    >
      <img
        src={src}
        alt={alt}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover"
      />
    </div>
  );
}
