import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useContactPhoto } from "@/lib/contact-photos";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Colors for initials, picked by the address so a sender always gets the
 * same one. Written out in full so Tailwind keeps them.
 */
const COLORS = [
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  "bg-amber-500/20 text-amber-800 dark:text-amber-300",
  "bg-lime-500/20 text-lime-800 dark:text-lime-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300",
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300",
];

function colorOf(key: string) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
}

/**
 * A sender's photo from your Google contacts (with contact photos on), or
 * their initials in their own color. Photos come from Google through the
 * app, never from the sender, so it can't tell anyone you looked.
 */
export function SenderAvatar({ name, email, size, className }: {
  name: string;
  email: string;
  size?: "default" | "sm" | "lg";
  className?: string;
}) {
  const label = name || email || "?";
  const photo = useContactPhoto(email);
  return (
    <Avatar size={size} className={className} aria-hidden>
      {photo && <AvatarImage src={photo} alt="" />}
      <AvatarFallback className={cn("font-medium", colorOf((email || name).toLowerCase()))}>
        {initials(label.includes("@") ? label.slice(0, label.indexOf("@")).replace(/[._+-]+/g, " ") : label)}
      </AvatarFallback>
    </Avatar>
  );
}
