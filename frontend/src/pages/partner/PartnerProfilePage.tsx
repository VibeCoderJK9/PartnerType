import { useCallback, useEffect, useState } from "react";
import type { User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { Button, Card } from "../../components/FormControls";
import { useI18n } from "../../i18n";
import { AccountCard, TierLadder } from "../profile/AccountCard";
import { ConnectCard } from "../profile/ConnectCard";
import { PasswordCard } from "../profile/PasswordCard";
import { TwoFactor } from "../profile/TwoFactor";

export function ProfileView({ area }: { area: "partner" | "admin" }) {
  const { user, api, refreshUser } = useAuth();
  const { t } = useI18n();

  // The session carries the basics; the account adds the phone, the tier and the
  // note. A form filled from the session would clear those when saved.
  const [account, setAccount] = useState<User | null>(null);
  const [failed, setFailed] = useState(false);
  const userId = user?.id;

  const loadAccount = useCallback(async () => {
    if (!userId) return;
    const data = await api.get<{ user?: User }>(`/api/users/${userId}`).catch(() => null);
    if (data?.user) setAccount(data.user);
    setFailed(!data?.user);
  }, [api, userId]);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  const shown = account ?? user;

  return (
    <AppShell area={area} heading={t("nav_profile")}>
      <div className="profile-stack">
        {shown ? (
          <>
            {account ? (
              <AccountCard
                user={account}
                onSaved={async () => {
                  await refreshUser();
                  await loadAccount();
                }}
              />
            ) : (
              <Card title={t("dane_profilu")}>
                {failed ? (
                  <div role="alert" className="stack-sm">
                    <p>{t("nie_udalo_sie_wczytac_danych_sprobuj_ponownie")}</p>
                    <div>
                      <Button variant="secondary" size="sm" onClick={() => void loadAccount()}>{t("sprobuj_ponownie")}</Button>
                    </div>
                  </div>
                ) : <span className="spinner" aria-label={t("loading")} />}
              </Card>
            )}
            {shown.role === "partner" ? <TierLadder user={shown} /> : null}
            <PasswordCard userId={shown.id} />
          </>
        ) : null}
        <TwoFactor />
        <ConnectCard />
      </div>
    </AppShell>
  );
}

export function PartnerProfilePage() {
  return <ProfileView area="partner" />;
}
