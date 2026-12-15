import { createContext, useContext } from "react";
import type { Place } from "./places";

export const NavigationContext = createContext<((place: Place) => void) | null>(null);
export const useOpenPlace = () => useContext(NavigationContext);
