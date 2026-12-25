import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../../../auth/AuthContext";

export interface Paged<T> {
  items: T[];
  page: number;
  per_page: number;
  total: number;
}

/** One page of a server list. Only the newest question may change what is shown. */
export function usePagedList<A extends Paged<unknown>>(path: string, filters: Record<string, string>) {
  const { api } = useAuth();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<A | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const newest = useRef(0);
  const query = new URLSearchParams({ page: String(page) });
  for (const [name, value] of Object.entries(filters)) if (value) query.set(name, value);
  const address = `${path}?${query}`;

  const reload = useCallback(async () => {
    const question = ++newest.current;
    try {
      const answer = await api.get<A>(address);
      if (question !== newest.current) return;
      setData(answer);
      setState("ready");
      const last = Math.max(1, Math.ceil(answer.total / answer.per_page));
      // The last row of the last page may just have gone.
      if (answer.items.length === 0 && answer.total > 0) setPage((now) => Math.min(now, last));
    } catch {
      if (question !== newest.current) return;
      setData(null);
      setState("failed");
    }
  }, [api, address]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.per_page)) : 1;
  return { data, state, page, pages, setPage, reload };
}
