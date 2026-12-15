import React from 'react';

export const BrandMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <svg
    viewBox="0 0 40 40"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect width="40" height="40" rx="10" className="fill-[#0B1220] dark:fill-[#14B8A6]/15" />
    <rect
      x="1"
      y="1"
      width="38"
      height="38"
      rx="9"
      stroke="currentColor"
      strokeOpacity="0.22"
      className="text-teal-500"
    />
    <path
      d="M14.2 10.5C11.6 10.5 9.8 12.6 9.8 15.5C9.8 18.6 11.4 20.5 12.2 24.4C12.7 27 13.3 29.8 15 29.8C16.4 29.8 17.1 27.6 18 25.3C18.6 23.7 19.2 23 20 23C20.8 23 21.4 23.7 22 25.3C22.9 27.6 23.6 29.8 25 29.8C26.7 29.8 27.3 27 27.8 24.4C28.6 20.5 30.2 18.6 30.2 15.5C30.2 12.6 28.4 10.5 25.8 10.5C23.8 10.5 22.4 11.7 21.2 12.2C20.4 12.5 19.6 12.5 18.8 12.2C17.6 11.7 16.2 10.5 14.2 10.5Z"
      fill="#14B8A6"
      fillOpacity="0.18"
      stroke="#14B8A6"
      strokeWidth="2"
      strokeLinejoin="round"
    />
    <path
      d="M16 15.8C17.1 16.5 18.5 16.9 20 16.9C21.5 16.9 22.9 16.5 24 15.8"
      stroke="#2DD4BF"
      strokeWidth="1.75"
      strokeLinecap="round"
    />
  </svg>
);
