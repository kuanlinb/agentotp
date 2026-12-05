/** 保險箱轉盤：外圈刻度慢慢轉，中間是鑰匙孔 */
export function Dial({ size = 220, spin = true }: { size?: number; spin?: boolean }) {
  const ticks = Array.from({ length: 60 }, (_, i) => i);
  return (
    <svg width={size} height={size} viewBox="0 0 200 200" aria-hidden="true">
      <defs>
        <radialGradient id="dial-face" cx="50%" cy="40%" r="65%">
          <stop offset="0%" stopColor="#25406a" />
          <stop offset="100%" stopColor="#0e1a2b" />
        </radialGradient>
        <linearGradient id="dial-brass" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f0cf86" />
          <stop offset="55%" stopColor="#c08a2b" />
          <stop offset="100%" stopColor="#8a5f17" />
        </linearGradient>
      </defs>
      <circle cx="100" cy="100" r="96" fill="url(#dial-brass)" />
      <circle cx="100" cy="100" r="88" fill="url(#dial-face)" />
      <g className={spin ? "dial-spin" : undefined}>
        {ticks.map((i) => {
          const major = i % 5 === 0;
          const a = (i / 60) * Math.PI * 2;
          const r1 = major ? 70 : 76, r2 = 84;
          return (
            <line key={i} x1={100 + r1 * Math.sin(a)} y1={100 - r1 * Math.cos(a)} x2={100 + r2 * Math.sin(a)} y2={100 - r2 * Math.cos(a)}
              stroke={major ? "#e7c47a" : "#5c7396"} strokeWidth={major ? 2.4 : 1.2} strokeLinecap="round" />
          );
        })}
        {[0, 10, 20, 30, 40, 50].map((n) => {
          const a = (n / 60) * Math.PI * 2;
          return (
            <text key={n} x={100 + 58 * Math.sin(a)} y={100 - 58 * Math.cos(a) + 3.5} textAnchor="middle" fontSize="10"
              fontFamily="Martian Mono Variable, monospace" fill="#9fb2cf">{n}</text>
          );
        })}
      </g>
      <circle cx="100" cy="100" r="34" fill="#0b1422" stroke="url(#dial-brass)" strokeWidth="3" />
      <circle cx="100" cy="94" r="8" fill="url(#dial-brass)" />
      <rect x="96.5" y="96" width="7" height="18" rx="2" fill="url(#dial-brass)" />
      <polygon points="100,4 95,14 105,14" fill="#f0cf86" />
    </svg>
  );
}
