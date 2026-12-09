// One counter, several events. Each event has its own menu rows (menu_items.event),
// its own orders and ticket numbers, and its own offline storage on the device.
// Adding an event = insert its menu rows + one entry here + its route.
export type EventConfig = {
  id: string;
  path: string;
  name: string;
  tagline: string;
  eyebrow: string;
  heading: string;
  categories: string[];
  /** Drinks the printed menu features, tagged "Season's pick". */
  picks: number[];
  manifest: string;
};

export const EVENTS: Record<string, EventConfig> = {
  hop: {
    id: "hop",
    path: "/hop",
    name: "Horn OK Please",
    tagline: "The Season Between",
    eyebrow: "THE SEASON BETWEEN",
    heading: "Something warm, something iced.",
    categories: ["All", "Standard", "Signature", "Seasonal", "Non-coffee", "Matcha", "Mocktails"],
    picks: [120, 141, 151],
    manifest: "/manifest.webmanifest",
  },
  taekwondo: {
    id: "taekwondo",
    path: "/taekwondo",
    name: "Taekwondo Tournament",
    tagline: "Good coffee. Good energy.",
    eyebrow: "INTERNATIONAL TAEKWONDO TOURNAMENT",
    heading: "Coffee & drinks, ringside.",
    categories: ["All", "Classic", "Signature", "Hot Chocolate", "Matcha", "Mocktails"],
    picks: [],
    manifest: "/manifest-taekwondo.webmanifest",
  },
};

const path = typeof location === "undefined" ? "/hop" : location.pathname.replace(/\/+$/, "");
export const CURRENT: EventConfig =
  Object.values(EVENTS).find((e) => e.path === path) ?? EVENTS.hop;
