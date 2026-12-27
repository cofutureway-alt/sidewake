/* One line weight, one grid. Every icon in the portal comes from here. */
const shapes = {
  home: 'M4 11L12 4L20 11V19.5H14.5V14H9.5V19.5H4Z',
  apps: 'M5.6 4h3.3A1.6 1.6 0 0 1 10.5 5.6v3.3A1.6 1.6 0 0 1 8.9 10.5H5.6A1.6 1.6 0 0 1 4 8.9V5.6A1.6 1.6 0 0 1 5.6 4ZM15.1 4h3.3A1.6 1.6 0 0 1 20 5.6v3.3a1.6 1.6 0 0 1-1.6 1.6h-3.3a1.6 1.6 0 0 1-1.6-1.6V5.6A1.6 1.6 0 0 1 15.1 4ZM5.6 13.5h3.3a1.6 1.6 0 0 1 1.6 1.6v3.3A1.6 1.6 0 0 1 8.9 20H5.6A1.6 1.6 0 0 1 4 18.4v-3.3a1.6 1.6 0 0 1 1.6-1.6ZM15.1 13.5h3.3a1.6 1.6 0 0 1 1.6 1.6v3.3a1.6 1.6 0 0 1-1.6 1.6h-3.3a1.6 1.6 0 0 1-1.6-1.6v-3.3a1.6 1.6 0 0 1 1.6-1.6Z',
  phone:
    'M9.5 2.5h5A2.5 2.5 0 0 1 17 5v14a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 19V5a2.5 2.5 0 0 1 2.5-2.5ZM11 18.5h2',
  activity: 'M3 12H7.5L10 6L14 18L16.5 12H21',
  search: 'M17.5 11a6.5 6.5 0 1 1-13 0a6.5 6.5 0 0 1 13 0ZM16 16L20.5 20.5',
  plus: 'M12 5V19M5 12H19',
  down: 'M7 10L12 15L17 10',
  right: 'M10 7L15 12L10 17',
  back: 'M19 12H5M11 6L5 12L11 18',
  check: 'M5 12.5L10 17.5L19 7',
  close: 'M6 6L18 18M18 6L6 18',
  link: 'M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7L11.8 6.5M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.3-1.3',
  file: 'M6 3.5H13.5L18.5 8.5V20.5H6ZM13 3.5V9H18.5',
  edit: 'M4.5 19.5L5.5 15.5L16 5L19 8L8.5 18.5ZM14 7L17 10',
  trash: 'M4.5 7H19.5M9.5 7V4.5H14.5V7M6.5 7L7.5 20H16.5L17.5 7M10.5 11V16M13.5 11V16',
  person:
    'M12 11.5a3.75 3.75 0 1 0 0-7.5a3.75 3.75 0 0 0 0 7.5ZM4.5 20c.9-3.6 3.9-5.5 7.5-5.5s6.6 1.9 7.5 5.5',
  download: 'M12 4V15M7.5 10.5L12 15L16.5 10.5M5 19.5H19',
  copy: 'M8.5 8.5H19.5V19.5H8.5ZM15.5 8.5V4.5H4.5V15.5H8.5',
  cable:
    'M8 3.5V8M12 3.5V8M6 8H14V11.5A4 4 0 0 1 10 15.5A4 4 0 0 1 6 11.5ZM10 15.5V17A3.5 3.5 0 0 0 17 17V12.5A2 2 0 0 1 21 12.5V20.5',
  network: 'M4 9.5A12 12 0 0 1 20 9.5M7 13A7.5 7.5 0 0 1 17 13M10 16.3A3 3 0 0 1 14 16.3',
  key: 'M14.5 14a4.75 4.75 0 1 0-4.6-3.6L4 16.3V20H7.7V17.7H10V15.5L11.5 14Q13 14 14.5 14ZM15.8 8.2H15.9',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  image: 'M4 5H20V19H4ZM4 15.5L9 11L13 15L15.5 13L20 16.5M15 9H15.01',
};

export type IconName = keyof typeof shapes;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="glyph"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3.4 : name === 'check' ? 2.1 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={shapes[name]} />
    </svg>
  );
}
