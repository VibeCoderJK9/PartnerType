import { waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { show } from "../../test/harness";
import { LoginPage } from "./LoginPage";

const logos = () => [...document.querySelectorAll<HTMLImageElement>(".auth-brand-logo img")].map((img) => [img.getAttribute("src"), img.className]);
const branding = (logo_version: string | null) => ({ "GET /api/branding": { company_name: "Acme", logo_version, partner_terms_url: null } });

// css/main.css hides the light logo in the dark theme and the dark one in the light theme.
it("has a logo for each theme on the sign-in page", async () => {
  show(<LoginPage />, { role: "none", url: "/", routes: branding(null) });
  await waitFor(() => expect(logos()).toEqual([
    ["/img/logo-light-128.png", "brand-logo brand-logo-light"],
    ["/img/logo-dark-128.png", "brand-logo brand-logo-dark"],
  ]));
});

it("shows the producer's own logo in both themes", async () => {
  show(<LoginPage />, { role: "none", url: "/", routes: branding("v7") });
  await waitFor(() => expect(logos()).toEqual([["/api/branding/logo?v=v7", "brand-logo"]]));
});
