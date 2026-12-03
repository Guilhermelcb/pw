import React from 'react';
const paths: Record<string, string> = {
  select: 'M4 3l5 17 3-7 7-3z',
  point: 'M12 21s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12z M14 9a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  line: 'M5 17l13-11 M3 15h4v4H3z M16 4h4v4h-4z',
  polygon: 'M4 6l13-2 4 11-12 5z M3 5h2v2H3z M16 3h2v2h-2z',
  distance: 'M3 15L15 3l6 6L9 21z M11 7l3 3 M8 10l2 2 M5 13l3 3',
  area: 'M3 5h16v15H3z M7 10l3-3 M6 15l8-8 M9 17l7-7',
  eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  off: 'M3 3l18 18 M3 12s3-5 7-6 M14 6c5 1 8 6 8 6l-3 3 M15 17c-7 4-13-5-13-5',
  layers: 'M3 8l9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  settings: 'M3 6h18 M3 12h18 M3 18h18 M8 3v6 M16 9v6 M9 15v6',
  undo: 'M9 5L3 11l6 6 M4 11h10c5 0 6 3 6 7',
  redo: 'M15 5l6 6-6 6 M20 11H10c-5 0-6 3-6 7',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  home: 'M3 10l9-7 9 7 M6 9v11h12V9 M10 20v-6h4v6',
  close: 'M5 5l14 14 M19 5L5 19',
  fit: 'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6',
  file: 'M5 3h10l4 4v14H5z M14 3v5h5',
  down: 'M6 9l6 6 6-6',
  import: 'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
  export: 'M12 16V4 M7 9l5-5 5 5 M4 16v5h16v-5',
  check: 'M4 12l5 5L20 6',
  panel: 'M3 4h18v16H3z M9 4v16',
  list: 'M4 6h2 M9 6h12 M4 12h2 M9 12h12 M4 18h2 M9 18h12',
};
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
