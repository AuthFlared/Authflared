import { useEffect, useState } from "react";

/** The value, but only after it has stopped changing for `delay` ms. Used to avoid one request per keystroke. */
export function useDebounced<T>(value: T, delay: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
