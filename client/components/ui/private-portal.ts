import { createContext } from "react";

// undefined outside private chat, true while private content is masked.
export const PrivatePortal = createContext<boolean | undefined>(undefined);
