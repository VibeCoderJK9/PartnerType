import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Check, CircleX, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { NotificationItem } from "../api/types";
import { useAuth } from "../auth/AuthContext";
import { useI18n } from "../i18n";
import { useLeadLabels } from "../leads/labels";
import { linkedPage, type Area } from "./navigation";

const POLL_MS = 30_000;
const SHOWN = 20;
const ICONS: Record<string, LucideIcon> = { success: Check, error: CircleX, warning: TriangleAlert, info: Info };

/** The stored sentence, or its translation when the dictionary knows the key. */
function useNotificationText() {
  const { t, formatNumber, formatCurrency } = useI18n();
  const { own } = useLeadLabels();
  return (item: NotificationItem, field: "title" | "body") => {
    const key = item[`${field}_key`];
    if (!key || t(key) === key) return item[field] ?? "";
    const params = { ...item.params };
    if (params.bonus) params.bonus = own(params.bonus, params.bonus_en);
    // Amounts are stored the English way ("2,520.50 EUR").
    for (const name of ["amount", "value"]) {
      const [, digits, currency] = /^(-?[\d,]+(?:\.\d+)?)( [A-Z]{3})?$/.exec(params[name] ?? "") ?? [];
      if (!digits) continue;
      const amount = Number(digits.replace(/,/g, ""));
      if (params.currency) {
        params[name] = formatCurrency(amount, params.currency);
        continue;
      }
      const decimals = Number.isInteger(amount) ? 0 : 2;
      params[name] = formatNumber(amount, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + (currency ?? "");
    }
    // The amount already carries its currency.
    if (params.currency && (params.amount || params.value)) params.currency = "";
    return t(key, params).trim();
  };
}

export function NotificationBell({ area }: { area: Area }) {
  const { api, user } = useAuth();
  const { t } = useI18n();
  const labels = useLeadLabels();
  const text = useNotificationText();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const userId = user?.id;

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ unread?: number; notifications?: NotificationItem[] }>("/api/notifications");
      setUnread(Number(data.unread) || 0);
      setItems(Array.isArray(data.notifications) ? data.notifications : []);
    } catch {
      // The next poll tries again.
    }
  }, [api]);

  useEffect(() => {
    if (!userId) return;
    void load();
    const poll = window.setInterval(() => {
      api
        .get<{ unread?: number }>("/api/notifications?unread=1")
        .then((data) => setUnread(Number(data.unread) || 0))
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(poll);
  }, [api, load, userId]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("click", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /** Marks one notification, or all of them when no id is given. */
  async function markRead(id?: number) {
    try {
      const data = await api.post<{ unread?: number }>("/api/notifications/read", id === undefined ? {} : { id });
      setUnread(Number(data.unread) || 0);
      setItems((list) => list.map((item) => (id === undefined || item.id === id ? { ...item, is_read: 1 } : item)));
    } catch {
      // Stays unread; opening the page matters more than the mark.
    }
  }

  async function openItem(item: NotificationItem) {
    if (!item.is_read) await markRead(item.id);
    const target = linkedPage(item.link, area);
    if (target) {
      setOpen(false);
      navigate(target);
    }
  }

  return (
    <div className="notif-bell" ref={root}>
      <button
        type="button"
        id="notif-btn"
        className="notif-btn"
        aria-label={t("notif_title")}
        aria-expanded={open}
        onClick={() => {
          if (!open) void load();
          setOpen(!open);
        }}
      >
        <Bell size={18} aria-hidden="true" />
        {unread > 0 ? <span className="notif-badge">{unread > 99 ? "99+" : unread}</span> : null}
      </button>
      {open ? (
        <div className="notif-dropdown open" role="region" aria-label={t("notif_title")}>
          <div className="notif-header">
            <span className="notif-title">{t("notif_title")}</span>
            {unread > 0 ? (
              <button type="button" className="notif-mark-all" onClick={() => void markRead()}>
                {t("notif_mark_all")}
              </button>
            ) : null}
          </div>
          {items.length === 0 ? <div className="notif-empty">{t("notif_empty")}</div> : (
            <ul className="notif-list">
              {items.slice(0, SHOWN).map((item) => {
                const type = item.type && ICONS[item.type] ? item.type : "info";
                const Icon = ICONS[type]!;
                const body = text(item, "body");
                return (
                  <li key={item.id}>
                    <button type="button" className={`notif-item${item.is_read ? "" : " unread"}`} onClick={() => void openItem(item)}>
                      <span className={`notif-icon notif-icon-${type}`} aria-hidden="true"><Icon size={14} /></span>
                      <span className="notif-item-body">
                        <span className="notif-item-title">{text(item, "title")}</span>
                        {body ? <span className="notif-item-body-text">{body}</span> : null}
                        <span className="notif-item-time">{labels.ago(item.created_at)}</span>
                      </span>
                      {item.is_read ? null : <span className="notif-dot" aria-hidden="true" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
