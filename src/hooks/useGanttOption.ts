// useGanttOption.ts — Ein/Aus-Option des Gantts (⋮ → Optionen). Pro Projekt im Browser gespeichert und zwischen Tab
// Bauteile und Abspielen abgeglichen (beide bleiben gemountet). Standard: aus.
import { useEffect, useState } from "react";
import { lsGet, lsSet } from "./lokalSpeicher";
import { nsKey } from "../types";

const EVENT = "4d-gantt-option";

export function useGanttOption(name: string, projectId: string | null): [boolean, (v: boolean) => void] {
  const key = nsKey(name, projectId);
  const [an, setAn] = useState(() => lsGet(key) === "1");
  useEffect(() => {
    setAn(lsGet(key) === "1");
    const onEvent = (e: Event) => { if ((e as CustomEvent<string>).detail === key) setAn(lsGet(key) === "1"); };
    window.addEventListener(EVENT, onEvent);
    return () => window.removeEventListener(EVENT, onEvent);
  }, [key]);
  const setze = (v: boolean) => {
    lsSet(key, v ? "1" : "0");
    setAn(v);
    window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
  };
  return [an, setze];
}
