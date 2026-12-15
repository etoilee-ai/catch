import { useState } from "react";

import type { Place, SettingsSection } from "../shared/places";
import { firstPage, type PageId } from "./pages";

type PageLocation = { page: PageId; place: Place | null };

const initialLocation: PageLocation = { page: firstPage, place: null };

export function usePageNavigation() {
  const [location, setLocation] = useState(initialLocation);
  const [beforeSettings, setBeforeSettings] = useState(initialLocation);
  const [returnPage, setReturnPage] = useState<"prompts" | "artifacts" | "search" | null>(null);
  const { page: current, place } = location;

  const changePage = (page: PageId, nextPlace: Place | null) => {
    if (page === "settings") {
      if (current !== "settings") setBeforeSettings(location);
      setLocation({
        page,
        place: nextPlace?.page === "settings" ? nextPlace : { page, section: "general" },
      });
      return;
    }
    if (current === "search" && nextPlace?.page === "projects") {
      setReturnPage(current);
    } else if (page !== "projects") {
      setReturnPage(null);
    } else if (
      nextPlace?.page === "projects" &&
      nextPlace.open?.kind === "conversation" &&
      (current === "artifacts" || (current === "prompts" && nextPlace.open.source?.kind === "prompt"))
    ) {
      setReturnPage(current);
    }
    setLocation({ page, place: nextPlace });
  };

  const settingsSection: SettingsSection = place?.page === "settings" ? place.section : "general";
  return {
    current,
    place,
    settingsSection,
    setSettingsSection: (section: SettingsSection) => changePage("settings", { page: "settings", section }),
    navigate: (page: PageId) => changePage(page, null),
    open: (target: Place) => changePage(target.page, target),
    returnPage,
    backToSource: () => {
      if (returnPage !== null) changePage(returnPage, null);
    },
    settingsReturnPage: current === "settings" ? beforeSettings.page : null,
    backFromSettings: () => setLocation(beforeSettings),
  };
}
