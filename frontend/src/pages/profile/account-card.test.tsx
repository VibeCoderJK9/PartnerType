import { screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import type { User } from "../../api/types";
import { el, show } from "../../test/harness";
import { AccountCard } from "./AccountCard";

const ADA = { id: 1, email: "a@test.pl", name: "Ada", company: "Acme", role: "partner" } as User;

function Refreshed() {
  const [user, setUser] = useState(ADA);
  return (
    <>
      <AccountCard user={user} onSaved={() => Promise.resolve()} />
      <button type="button" onClick={() => setUser({ ...ADA })}>refresh</button>
    </>
  );
}

it("keeps what is being typed when the account is read again", async () => {
  const { user } = show(<Refreshed />, { role: "partner" });
  await screen.findByDisplayValue("Acme");
  await user.type(el("prof-company"), " Updated");
  await user.click(screen.getByRole("button", { name: "refresh" }));
  expect(el("prof-company")).toHaveValue("Acme Updated");
});
