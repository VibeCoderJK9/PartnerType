import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export interface Tab {
  /** Part of the address (#links) and, with "tab-" in front, the id of the panel. */
  id: string;
  label: string;
  content: ReactNode;
}

/**
 * Tabs whose choice is in the address, so a link and the Back button reach
 * them; the first one needs no address. A panel stays in the page once opened,
 * so what is typed there survives a look at another one.
 */
export function Tabs({ tabs }: { tabs: Tab[] }) {
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const active = (tabs.find((tab) => `#${tab.id}` === hash) ?? tabs[0])!.id;
  const [opened, setOpened] = useState([active]);
  if (!opened.includes(active)) setOpened([...opened, active]);

  return (
    <>
      <div className="tabs-bar" role="tablist">
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={tab.id === active}
            aria-controls={`tab-${tab.id}`}
            className={`tab-btn${tab.id === active ? " active" : ""}`}
            data-tab={`tab-${tab.id}`}
            onClick={() => navigate({ search, hash: index ? `#${tab.id}` : "" }, { replace: true })}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <section
          key={tab.id}
          id={`tab-${tab.id}`}
          role="tabpanel"
          className={`tab-panel${tab.id === active ? " active" : ""}`}
          hidden={tab.id !== active}
        >
          {opened.includes(tab.id) ? tab.content : null}
        </section>
      ))}
    </>
  );
}
