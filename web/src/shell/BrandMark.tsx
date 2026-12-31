export function BrandMark({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  const px = size === 'lg' ? 40 : 28;
  return (
    <svg
      aria-hidden="true"
      className={size === 'lg' ? 'brand-mark is-lg' : 'brand-mark'}
      height={px}
      viewBox="0 0 192 192"
      width={px}
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect fill="#0e141c" height="192" rx="44" width="192" />
      <rect
        fill="none"
        height="182"
        rx="39"
        stroke="#7dd3fc"
        strokeOpacity="0.22"
        strokeWidth="5"
        width="182"
        x="5"
        y="5"
      />
      <path
        d="M52 100l28 28 62-64"
        fill="none"
        stroke="#7dd3fc"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="17"
      />
    </svg>
  );
}
