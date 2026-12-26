interface AppLogoProps {
  className?: string;
}

export function AppLogo({ className = "w-7 h-7" }: AppLogoProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="88 88 848 848"
      fill="none"
      className={className}
      aria-label="VideoExpert Logo"
    >
      <rect x="88" y="88" width="848" height="848" rx="192" fill="#111622" />
      <rect
        x="96"
        y="96"
        width="832"
        height="832"
        rx="184"
        stroke="#2A344D"
        strokeWidth="16"
      />
      <path
        d="M 292.00 327.48 A 42.00 42.00 0 0 1 352.55 289.80 L 429.07 327.46 A 16.00 16.00 0 0 1 438.00 341.82 L 438.00 682.18 A 16.00 16.00 0 0 1 429.07 696.54 L 352.55 734.20 A 42.00 42.00 0 0 1 292.00 696.52 Z"
        fill="#F4F7FC"
      />
      <path
        d="M 510.00 393.00 A 16.00 16.00 0 0 1 533.07 378.65 L 727.44 474.32 A 42.00 42.00 0 0 1 727.44 549.68 L 533.07 645.35 A 16.00 16.00 0 0 1 510.00 631.00 Z"
        fill="#00D1FF"
      />
      <rect x="460" y="256" width="28" height="532" rx="14" fill="#FF3B5C" />
      <path
        d="M 432.00 246.00 A 14.00 14.00 0 0 1 446.00 232.00 L 502.00 232.00 A 14.00 14.00 0 0 1 516.00 246.00 L 516.00 267.40 A 10.00 10.00 0 0 1 512.51 274.99 L 480.51 302.42 A 10.00 10.00 0 0 1 467.49 302.42 L 435.49 274.99 A 10.00 10.00 0 0 1 432.00 267.40 Z"
        fill="#FF3B5C"
      />
    </svg>
  );
}
