import mailLight from "@/assets/brand/uvro-mail-lockup-light.svg";
import mailDark from "@/assets/brand/uvro-mail-lockup-dark.svg";
import calendarLight from "@/assets/brand/uvro-calendar-lockup-light.svg";
import calendarDark from "@/assets/brand/uvro-calendar-lockup-dark.svg";
import calendarIcon from "@/assets/brand/uvro-calendar-small.svg";
import peopleLight from "@/assets/brand/uvro-people-lockup-light.svg";
import peopleDark from "@/assets/brand/uvro-people-lockup-dark.svg";
import peopleIcon from "@/assets/brand/uvro-people-small.svg";
import type { AppModule } from "@/lib/app-module";

type ModuleBrand = {
  name: string;
  label: string;
  shortcut: string;
  icon: string;
  lightLockup: string;
  darkLockup: string;
};

export const MODULE_BRANDS: Record<AppModule, ModuleBrand> = {
  mail: {
    name: "Uvro Mail",
    label: "Mail",
    shortcut: "Ctrl+1",
    icon: `${import.meta.env.BASE_URL}favicon.svg`,
    lightLockup: mailLight,
    darkLockup: mailDark,
  },
  calendar: {
    name: "Uvro Calendar",
    label: "Calendar",
    shortcut: "Ctrl+2",
    icon: calendarIcon,
    lightLockup: calendarLight,
    darkLockup: calendarDark,
  },
  people: {
    name: "Uvro People",
    label: "People",
    shortcut: "Ctrl+3",
    icon: peopleIcon,
    lightLockup: peopleLight,
    darkLockup: peopleDark,
  },
};
