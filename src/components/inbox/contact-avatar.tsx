import { User } from "lucide-react";
import { cn } from "@/lib/utils";

interface ContactAvatarProps {
  /** Photo URL when one is known (WhatsApp never supplies it; set manually). */
  avatarUrl?: string | null;
  /** Name or phone shown as fallback; also seeds the colour. */
  name: string;
  /** Tailwind size + text classes, e.g. "h-10 w-10 text-sm". */
  className?: string;
  /** "attention" tints the avatar softly (e.g. the buyer is waiting for an admin). */
  tone?: "default" | "attention";
}

// Soft, readable pairs (light bg / dark text) so every buyer gets a stable,
// distinct avatar instead of a grey circle.
const PALETTE = [
  "bg-rose-100 text-rose-700",
  "bg-orange-100 text-orange-700",
  "bg-amber-100 text-amber-700",
  "bg-lime-100 text-lime-700",
  "bg-emerald-100 text-emerald-700",
  "bg-teal-100 text-teal-700",
  "bg-sky-100 text-sky-700",
  "bg-indigo-100 text-indigo-700",
  "bg-violet-100 text-violet-700",
  "bg-fuchsia-100 text-fuchsia-700",
];

function colourFor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/** First letter or digit of the name, or null when there is none. */
function initialOf(name: string): string | null {
  const m = name.match(/[\p{L}\p{N}]/u);
  return m ? m[0].toUpperCase() : null;
}

/** Contact picture: the photo if we have one, else a coloured initial. */
export function ContactAvatar({
  avatarUrl,
  name,
  className,
  tone = "default",
}: ContactAvatarProps) {
  const base =
    "flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold";
  if (avatarUrl) {
    return (
      <div
        className={cn(
          base,
          "bg-muted",
          tone === "attention" && "ring-2 ring-amber-300 dark:ring-amber-500/50",
          className,
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={avatarUrl} alt={name} className="h-full w-full object-cover" />
      </div>
    );
  }
  const initial = initialOf(name);
  return (
    <div
      className={cn(
        base,
        tone === "attention"
          ? "bg-amber-200 text-amber-900 dark:bg-amber-500/30 dark:text-amber-200"
          : colourFor(name || "?"),
        className,
      )}
      aria-hidden
    >
      {initial ?? <User className="h-1/2 w-1/2" />}
    </div>
  );
}
