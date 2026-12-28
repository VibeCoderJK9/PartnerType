import { waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

/** Answers the panel's own question and gives back what it said. */
export async function answer(user: UserEvent, yes = true) {
  const box = await waitFor(() => {
    const found = document.getElementById("ask");
    if (!found) throw new Error("nothing was asked");
    return found;
  });
  const said = (box.textContent ?? "").replace(/\s/g, " ");
  await user.click(box.querySelector(yes ? "#ask-yes" : "#ask-no") as HTMLElement);
  return said;
}
