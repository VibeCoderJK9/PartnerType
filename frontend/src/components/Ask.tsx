import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { Button } from "./FormControls";
import { Modal } from "./Modal";

interface Question {
  text: string;
  /** What happens on a yes; both the title and the button say it. */
  action: string;
  /** Hard to take back, so the keyboard starts on Cancel. */
  danger?: boolean;
}
type Ask = (question: Question) => Promise<boolean>;

const AskContext = createContext<Ask | null>(null);

/** One question at a time, in the language and the looks of the panel. */
export function AskProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [asked, setAsked] = useState<(Question & { answer: (yes: boolean) => void }) | null>(null);
  const ask = useCallback<Ask>((question) => new Promise((answer) => setAsked({ ...question, answer })), []);

  function reply(yes: boolean) {
    setAsked(null);
    asked?.answer(yes);
  }

  return (
    <AskContext.Provider value={ask}>
      {children}
      {asked ? (
        <Modal
          open
          id="ask"
          size="sm"
          title={asked.action}
          onClose={() => reply(false)}
          footer={
            <>
              <Button id="ask-no" variant="secondary" autoFocus={asked.danger} onClick={() => reply(false)}>
                {t("action_cancel")}
              </Button>
              <Button id="ask-yes" variant={asked.danger ? "danger" : "primary"} autoFocus={!asked.danger} onClick={() => reply(true)}>
                {asked.action}
              </Button>
            </>
          }
        >
          <p className="ask-text">{asked.text}</p>
        </Modal>
      ) : null}
    </AskContext.Provider>
  );
}

export function useAsk(): Ask {
  const ask = useContext(AskContext);
  if (!ask) throw new Error("useAsk must be used within AskProvider");
  return ask;
}
