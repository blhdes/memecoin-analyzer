import { useState } from "react";

/** The token's own image (through our server's proxy), or its initials when it has none. */
export function TokenAvatar({ address, symbol, image, size }: { address: string; symbol: string | null; image: boolean; size: number }) {
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const style = { width: size, height: size };

  if (!image || failedFor === address) {
    const initials = Array.from((symbol ?? "?").replace(/^\$/, "")).slice(0, 2).join("").toUpperCase();
    return (
      <span aria-hidden="true" style={{ ...style, fontSize: Math.round(size * 0.32) }} className="flex shrink-0 items-center justify-center rounded-full bg-grid font-semibold">
        {initials}
      </span>
    );
  }
  return (
    <img
      src={`/api/token/${address}/image`}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      style={style}
      onError={() => setFailedFor(address)}
      className="shrink-0 rounded-full bg-grid object-cover"
    />
  );
}
