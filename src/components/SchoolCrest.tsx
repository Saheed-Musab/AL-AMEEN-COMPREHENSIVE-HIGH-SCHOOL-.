import React, { useState } from 'react';

interface SchoolCrestProps {
  className?: string;
}

/**
 * Displays the official uploaded Al-Ameen Comprehensive High School crest/logo
 * with an automatic vector crest fallback if image loading fails.
 */
export const SchoolCrest: React.FC<SchoolCrestProps> = ({ className = 'w-10 h-10' }) => {
  const [imgFailed, setImgFailed] = useState(false);

  if (!imgFailed) {
    return (
      <img
        src="/assets/aistudio/images_3061cf35.jpg"
        alt="Al-Ameen Comprehensive High School Crest"
        className={`${className} rounded-md object-contain bg-white`}
        loading="eager"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
      />
    );
  }

  return (
    <svg
      viewBox="0 0 120 120"
      className={className}
      role="img"
      aria-label="Al-Ameen Comprehensive High School Crest"
    >
      <circle cx="60" cy="56" r="48" fill="#14532D" stroke="#D97706" strokeWidth="3.5" />
      <circle cx="60" cy="56" r="42" fill="none" stroke="#FFFFFF" strokeWidth="1.5" strokeOpacity="0.85" />
      <path d="M66 25 A12 12 0 1 0 66 47 A9.5 9.5 0 1 1 66 25 Z" fill="#FFFFFF" />
      <polygon
        points="68,31 69.8,35 74,35.4 70.8,38.2 71.8,42.3 68,40 64.2,42.3 65.2,38.2 62,35.4 66.2,35"
        fill="#FBBF24"
      />
      <path
        d="M35 55 C45 51, 55 54, 60 58 C65 54, 75 51, 85 55 L85 77 C75 73, 65 76, 60 80 C55 76, 45 73, 35 77 Z"
        fill="#FFFFFF"
      />
      <line x1="60" y1="58" x2="60" y2="80" stroke="#14532D" strokeWidth="2" />
      <path d="M16 93 Q60 108 104 93 L99 105 Q60 118 21 105 Z" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.2" />
      <text x="60" y="104" textAnchor="middle" fill="#FFFFFF" fontSize="7.2" fontWeight="700" fontFamily="sans-serif">
        KNOWLEDGE & CREATIVITY
      </text>
    </svg>
  );
};
