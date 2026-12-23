import { useCallback, useEffect, useState } from "react";
import type { User } from "../../api/types";
import { useAuth } from "../../auth/AuthContext";
import { AppShell } from "../../components/AppShell";
import { useI18n } from "../../i18n";
import { AccountCard, TierLadder } from "../profile/AccountCard";
import { ConnectCard } from "../profile/ConnectCard";
import { PasswordCard } from "../profile/PasswordCard";
import { TwoFactor } from "../profile/TwoFactor";

export function ProfileView({ area }: { area: "partner" | "admin" }) {
  const { user, api, refreshUser } = useAuth();
  const { t } = useI18n();

  // The session carries the basics; the account adds the tier and the note.
  const [account, setAccount] = useState<User | null>(null);
  const userId = user?.id;

  const loadAccount = useCallback(async () => {
    if (!userId) return;
    const data = await api.get<{ user?: User }>(`/api/users/${userId}`).catch(() => null);
    if (data?.user) setAccount(data.user);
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
            <AccountCard
              user={shown}
              onSaved={async () => {
                await refreshUser();
                await loadAccount();
              }}
            />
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
