import { useEffect, useRef } from "react";
import { writeStoredJson } from "../data/localStoragePreference";

export function usePersistedValue<T>(
  key: string,
  value: T,
  serialize: (value: T) => unknown = (value) => value,
) {
  const persisted = useRef(value);
  useEffect(() => {
    if (persisted.current === value) return;
    persisted.current = value;
    writeStoredJson(key, serialize(value));
  }, [value]);
}
